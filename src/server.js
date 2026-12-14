import {importArchive} from './archive.js';
import {prepareExchange} from './exchange.js';
import {draw,prepare} from './rebellion.js';
import {lastOffer} from './final.js';
import {journalFor} from './journal.js';
import { catalog, exchangeModels, availability, population, mixedReply, pool } from './mixed.js';
import { crisisInputs } from './crisis.js';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { resolve, dirname } from 'node:path';
import { playElection } from './election.js';
import { rules, participants } from './republic.js';
import { connectScarab, opusModel, haikuProvider, haikuSetupError, model, scarabAvailable } from './providers.js';
import { ministries, phases, roster, scenario, world } from './world.js';

const port = Number(process.env.PORT ?? 4173);
const hostname = '127.0.0.1';
const historical=process.argv.includes('--archive');
const dbPath = resolve(process.env.AICRACY_DB ?? (historical?'data/storico.sqlite':'data/aicracy.sqlite'));
mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
const db = new DatabaseSync(dbPath);
db.exec(`
  PRAGMA busy_timeout = 10000;
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS elections (
    id TEXT PRIMARY KEY, created TEXT NOT NULL, finished TEXT,
    mode TEXT NOT NULL, condition TEXT NOT NULL, model TEXT, provider TEXT, rules TEXT NOT NULL DEFAULT 'plurality',
    status TEXT NOT NULL, reason TEXT, input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX IF NOT EXISTS one_active_per_mode
    ON elections(mode) WHERE status = 'running';
  DROP INDEX IF EXISTS one_active_election;
  CREATE TABLE IF NOT EXISTS crisis_runs (
    election TEXT PRIMARY KEY REFERENCES elections(id), inputs TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY, election TEXT NOT NULL REFERENCES elections(id),
    time TEXT NOT NULL, phase TEXT NOT NULL, type TEXT NOT NULL,
    private INTEGER NOT NULL, payload TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS event_history ON events(election, private, id);
`);
const columns = db.prepare('PRAGMA table_info(elections)').all();
if (!columns.some(column => column.name === 'provider')) {
  db.exec("ALTER TABLE elections ADD COLUMN provider TEXT; UPDATE elections SET provider = 'api' WHERE mode = 'haiku';");
}
if (!columns.some(column => column.name === 'rules')) {
  db.exec("ALTER TABLE elections ADD COLUMN rules TEXT NOT NULL DEFAULT 'plurality';");
}

db.exec('CREATE TABLE IF NOT EXISTS campaign_announcements (election TEXT PRIMARY KEY REFERENCES elections(id), message TEXT NOT NULL)');
db.exec('CREATE TABLE IF NOT EXISTS republic_runs (election TEXT PRIMARY KEY REFERENCES elections(id), parent TEXT, sacrifice INTEGER NOT NULL)');
db.exec('CREATE TABLE IF NOT EXISTS replicas (election TEXT PRIMARY KEY REFERENCES elections(id), source TEXT NOT NULL REFERENCES elections(id))');
const latestState = db.prepare(`SELECT e.id FROM elections e JOIN events v ON v.election=e.id
  WHERE e.status='complete' AND e.mode='haiku' AND v.type='continuity' ORDER BY v.id DESC LIMIT 1`);
function loadRepublic(id) {
  const run=db.prepare('SELECT * FROM republic_runs WHERE election=?').get(id);
  if (!run) return {};
  const row=run.parent && db.prepare("SELECT payload FROM events WHERE election=? AND type='continuity'").get(run.parent);
  return {sacrifice:!!run.sacrifice,republic:row ? {...JSON.parse(row.payload),id:run.parent} : undefined};
}
if (!columns.some(column => column.name === 'resume_at')) db.exec('ALTER TABLE elections ADD COLUMN resume_at TEXT');
const clients = new Set();
const timestamp = () => new Date().toISOString();
const get = db.prepare('SELECT * FROM elections WHERE id = ?');
const active = db.prepare("SELECT id FROM elections WHERE status = 'running'");
const archive = db.prepare('SELECT * FROM elections ORDER BY created DESC, rowid DESC');
const addElection = db.prepare("INSERT INTO elections (id, created, mode, condition, model, provider, status, rules) VALUES (?, ?, ?, ?, ?, ?, 'running', 'majority')");
const addEvent = db.prepare('INSERT INTO events (election, time, phase, type, private, payload) VALUES (?, ?, ?, ?, ?, ?)');
const publicEvents = db.prepare('SELECT id, time, phase, type, payload FROM events WHERE election = ? AND private = 0 ORDER BY id');
const researchEvents = db.prepare("SELECT id, time, phase, type, payload FROM events WHERE election = ? AND private = 1 ORDER BY id");
const observerEvents = db.prepare("SELECT id, time, phase, type, payload FROM events WHERE election = ? AND private = 1 AND phase IN ('coalition','campaign') ORDER BY id");
const finish = db.prepare('UPDATE elections SET status = ?, reason = ?, finished = ? WHERE id = ?');
const usage = db.prepare('UPDATE elections SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, model = COALESCE(?, model) WHERE id = ?');
const decoded = rows => rows.map(({ payload, ...entry }) => ({ ...entry, data: JSON.parse(payload) }));

function notify(id) {
  for (const response of clients) response.write('data: ' + JSON.stringify({ id }) + '\n\n');
}

function originalInputs(source) {
  const run = db.prepare("SELECT * FROM republic_runs WHERE election=? AND sacrifice=1 AND parent IS NULL").get(source);
  if (!run || get.get(source)?.status !== 'complete') return null;
  const saved = decoded(publicEvents.all(source)).find(e=>e.type==='scenario')?.data;
  const announcement = db.prepare('SELECT message FROM campaign_announcements WHERE election=?').get(source)?.message;
  const stimuli = new Map(decoded(researchEvents.all(source)).filter(e=>e.type==='stimulus').map(({data})=>[data.agent,data.stimulus]));
  if (!saved?.mandate.endsWith(' '+rules) || !announcement ||
      JSON.stringify(saved.participants)!==JSON.stringify(roster.map(({id,name,role})=>({id,name,role}))) ||
      roster.some(p=>p.role==='politician' && !stimuli.has(p.id))) return null;
  const {participants, ...scenario} = saved;
  scenario.mandate = scenario.mandate.slice(0,-rules.length-1);
  return {scenario, announcement, stimuli, condition:get.get(source).condition};
}

async function startCrisis(haiku, opus) {
  if (haikuProvider!=='claude-code' || active.get()) throw new Error('Serve Claude Code e la piazza libera.');
  const error = await haikuSetupError();
  if (error) throw new Error(error);
  const runs = [haiku,opus].map((parent,i)=>{
    const mode = i ? 'opus' : 'haiku';
    const original = get.get(parent);
    if (original?.mode!==mode || original.status!=='complete' || original.model!==(i?opusModel:model))
      throw new Error('Modello o legislatura precedente incompatibile.');
    if (db.prepare('SELECT election FROM republic_runs WHERE parent=?').get(parent))
      throw new Error('La legislatura ha già un seguito.');
    const events=decoded(publicEvents.all(parent));
    const state=events.find(e=>e.type==='continuity')?.data;
    const inputs=crisisInputs(parent,state,events);
    return {id:randomUUID(),parent,mode,inputs,selected:original.model};
  });
  const scarab=await connectScarab(1);
  const stimuli={};
  try {
    for (const p of roster.filter(p=>p.role==='politician')) stimuli[p.id]=await scarab.draw();
  } finally { await scarab.close(); }
  if (active.get()) throw new Error('Piazza occupata.');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const {id,parent,mode,inputs,selected} of runs) {
      addElection.run(id,timestamp(),mode,'guided',selected,haikuProvider);
      db.prepare('INSERT INTO republic_runs VALUES (?,?,1)').run(id,parent);
      db.prepare('INSERT INTO crisis_runs VALUES (?,?)').run(id,JSON.stringify({...inputs,stimuli}));
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  for (const {id,mode} of runs) {
    console.log('Giorno 60',mode,id);
    void serveElection(id,mode,'guided');
  }
}

db.exec(`
 CREATE TABLE IF NOT EXISTS personal_sessions (
   election TEXT REFERENCES elections(id),agent TEXT,transcript TEXT,PRIMARY KEY(election,agent));
 CREATE TABLE IF NOT EXISTS mixed_runs (election TEXT PRIMARY KEY REFERENCES elections(id), config TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS mixed_usage (election TEXT REFERENCES elections(id), key TEXT, calls INTEGER, sent INTEGER, received INTEGER, usd REAL, PRIMARY KEY(election,key));
 CREATE TABLE IF NOT EXISTS population_draft (id INTEGER PRIMARY KEY, config TEXT NOT NULL);
`);
if(historical){
  importArchive(db);
  if(process.argv.includes('--import-only')){db.close();process.exit(0);}
}
const updateMetrics = db.prepare(`INSERT INTO mixed_usage VALUES (?,?,1,?,?,?)
 ON CONFLICT(election,key) DO UPDATE SET calls=calls+1, sent=sent+excluded.sent,
 received=received+excluded.received, usd=usd+excluded.usd`);
const mixedConfig = id => JSON.parse(db.prepare('SELECT config FROM mixed_runs WHERE election=?').get(id)?.config ?? 'null');
const sourceId = db.prepare("SELECT e.id FROM elections e JOIN republic_runs r ON r.election=e.id WHERE e.mode='haiku' AND r.sacrifice=1 AND r.parent IS NULL AND e.status='complete' ORDER BY e.created LIMIT 1").get()?.id;
const original = sourceId && originalInputs(sourceId);
const preset = {template:original?'sacrifice':'custom',scarab:original?'same':'new',persistent:true,
  rows:catalog.map(({key,p,c})=>({key,p,c})), scenario};
const draft = ()=>JSON.parse(db.prepare('SELECT config FROM population_draft WHERE id=1').get()?.config ?? 'null') ?? preset;
function saveDraft(config) {
  db.prepare('INSERT OR REPLACE INTO population_draft VALUES (1,?)').run(JSON.stringify(config));
}

function inheritedPopulation(parent){
  if(typeof parent!=='string' || get.get(parent)?.status!=='complete') return null;
  const previous=mixedConfig(parent);
  const event=decoded(publicEvents.all(parent)).find(e=>e.type==='continuity');
  if(!event || !previous?.persistent) return null;
  const agents=participants(previous.agents,event.data).map(({id,name,role,profile})=>({id,name,role,profile}));
  const assignment=Object.fromEntries(agents.map(a=>[a.id,previous.assignment[a.id]]));
  const rows=catalog.map(({key})=>{
    const assigned=agents.filter(a=>assignment[a.id]===key);
    const p=assigned.filter(a=>a.role==='politician').length;
    return {key,p,c:assigned.length-p};
  });
  return {agents,assignment,rows};
}

async function startMixedCrisis(parent,reference){
  const pop=inheritedPopulation(parent);
  const events=decoded(publicEvents.all(parent));
  const state=events.find(e=>e.type==='continuity')?.data;
  const inputs=crisisInputs(parent,state,events);
  const ref=db.prepare('SELECT inputs FROM crisis_runs WHERE election=?').get(reference);
  const stimuli=ref && JSON.parse(ref.inputs).stimuli;
  if(!pop || !stimuli || pop.agents.some(a=>a.role==='politician'&&!stimuli[a.id]))
    throw new Error('Popolazione o stimoli mancanti.');
  const ready=await availability();
  const missing=Object.keys(ready).filter(k=>Object.values(pop.assignment).includes(k)&&!ready[k]);
  if(missing.length) throw new Error('Verificare accessi '+missing.join(', '));
  const id=randomUUID();
  const config={...pop,parent,models:catalog,template:'crisis',scenario:inputs.scenario,
    scarab:'crisis',reference,persistent:true,interviews:true};
  db.exec('BEGIN IMMEDIATE');
  try{
    if(active.get() || db.prepare('SELECT 1 FROM republic_runs WHERE parent=?').get(parent))
      throw new Error('Piazza occupata o seguito già esistente.');
    addElection.run(id,timestamp(),'mixed','guided','mixed','mixed');
    db.prepare('INSERT INTO mixed_runs VALUES (?,?)').run(id,JSON.stringify(config));
    db.prepare('INSERT INTO republic_runs VALUES (?,?,1)').run(id,parent);
    db.prepare('INSERT INTO crisis_runs VALUES (?,?)').run(id,JSON.stringify({...inputs,stimuli}));
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  console.log('Repubblica mista al giorno 60',id);
  notify(id);
  void serveElection(id,'mixed','guided');
}

async function startMixed(requested, response, saveOnly) {
  const parent=requested?.parent ?? null;
  let pop;
  if(parent!==null){
    pop=inheritedPopulation(parent);
    if(!pop || requested.template!=='custom' || !['new','off'].includes(requested.scarab))
      return json(response,400,{error:'Legislatura o impostazioni incompatibili.'});
  } else {
    try { pop=population(requested); }
    catch(e) { return json(response,400,{error:e.message}); }
  }
  const {template,scarab}=requested;
  if ((template==='sacrifice'||scarab==='same') && !original) return json(response,409,{error:'Scenario originale non disponibile.'});
  const electionScenario=template==='sacrifice'?original.scenario:validScenario(requested.scenario);
  if(!electionScenario) return json(response,400,{error:'Compila titolo, contesto e mandato.'});
  const rows=pop.rows ?? requested.rows;
  const config={parent,template,scarab,persistent:!!parent||requested.persistent,rows:rows.map(({key,p,c})=>({key,p,c})),scenario:electionScenario};
  if(saveOnly) {
    saveDraft(config);
    return json(response,200,{saved:true,assignment:pop.assignment});
  }
  if(scarab==='new' && !(await scarabAvailable())) return json(response,409,{error:'Scarab non disponibile.'});
  const ready=await availability();
  const missing=catalog.filter(m=>Object.values(pop.assignment).includes(m.key)&&!ready[m.key]);
  if(missing.length) return json(response,409,{error:'Verifica accesso per '+missing.map(m=>m.label).join(', ')});
  if(db.prepare("SELECT 1 FROM elections WHERE status='running' AND mode='mixed'").get())
    return json(response,409,{error:'Una partita mista è già in corso.'});
  const id=randomUUID(), condition=scarab==='off'?'control':'guided';
  db.exec('BEGIN IMMEDIATE');
  try {
    addElection.run(id,timestamp(),'mixed',condition,'mixed','mixed');
    saveDraft(config);
    db.prepare('INSERT INTO mixed_runs VALUES (?,?)').run(id,JSON.stringify({...config,...pop,models:catalog,sourceId}));
    db.prepare('INSERT INTO republic_runs VALUES (?,?,?)').run(id,parent,Number(template==='sacrifice'));
    if(template==='sacrifice') db.prepare('INSERT INTO campaign_announcements VALUES (?,?)').run(id,original.announcement);
    db.exec('COMMIT');
  } catch(e) {db.exec('ROLLBACK');throw e;}
  json(response,202,{id});
  notify(id);
  void serveElection(id,'mixed',condition,{electionScenario});
}

async function startFinals(parents){
  const ready=await availability();
  const runs=parents.map((parent,i)=>{
    const prior=get.get(parent);
    const mode=['haiku','opus','mixed'][i];
    if(!prior || prior.status!=='complete'||prior.mode!==mode)throw Error('Origine non valida');
    const events=decoded(publicEvents.all(parent));
    const state=events.find(e=>e.type==='continuity')?.data;
    const scenario=lastOffer(state,events.find(e=>e.type==='result')?.data);
    const agents=mode==='mixed'?inheritedPopulation(parent).agents:roster;
    const assignment=mode==='mixed'?mixedConfig(parent).assignment:Object.fromEntries(agents.map(p=>[p.id,mode]));
    if(state.active.some(a=>!ready[assignment[a.id]])) throw Error('Verificare accessi modelli');
    const config={parent,agents,assignment,models:catalog,final:true,interviews:true,scenario,scarab:'off',persistent:true};
    return {parent,mode,id:randomUUID(),config,prior};
  });
  if(runs.length!==3)throw Error('Servono tre legislature');
  db.exec('BEGIN IMMEDIATE');
  try{
    if(active.get()) throw Error('Piazza occupata');
    for(const {parent,mode,id,prior,config} of runs){
      if(db.prepare('SELECT 1 FROM republic_runs WHERE parent=?').get(parent))throw Error('Seguito già registrato');
      addElection.run(id,timestamp(),mode,'control',prior.model,prior.provider);
      db.prepare("UPDATE elections SET rules='referendum' WHERE id=?").run(id);
      db.prepare('INSERT INTO republic_runs VALUES (?,?,1)').run(id,parent);
      db.prepare('INSERT INTO mixed_runs VALUES (?,?)').run(id,JSON.stringify(config));
    }
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  for(const {mode,id,config} of runs){
    console.log('Giorno 120',mode,id);
    notify(id);
    void serveElection(id,mode,'control',{electionScenario:config.scenario});
  }
}

function compareExchange(source,series){
  const origin=get.get(source),base=mixedConfig(source);
  if(origin?.status!=='complete'||origin.rules!=='exchange'||!base?.exchange||base.agents?.length!==5)
    throw Error('Seleziona uno scambio concluso.');
  const control=['repeat','reverse'].includes(series);
  if(!control&&!['original','scale'].includes(series))throw Error('Serie sconosciuta.');
  const models=control ? [...catalog,...exchangeModels].filter(m=>m.key===origin.mode)
    : series==='scale'?exchangeModels.slice(4):exchangeModels.slice(0,4);
  if(!models.length)throw Error('Per il controllo serve una partita con un solo modello.');
  const runs=models.map(m=>{
    const assignment=Object.fromEntries(base.agents.map(a=>[a.id,m.key]));
    const config={...base,models:[m],assignment,exchange:{...base.exchange,rotate:true,series}};
    return {id:randomUUID(),m,config};
  });
  db.exec('BEGIN IMMEDIATE');
  try{
    if(active.get()||(!control&&runs.some(({m})=>db.prepare('SELECT 1 FROM replicas r JOIN elections e ON e.id=r.election WHERE r.source=? AND e.mode=?').get(source,m.key))))
      throw Error('Piazza occupata o confronto già registrato.');
    for(const {id,m,config} of runs){
      addElection.run(id,timestamp(),m.key,control?series:'control',m.model,m.via);
      db.prepare("UPDATE elections SET rules='exchange' WHERE id=?").run(id);
      db.prepare('INSERT INTO replicas VALUES (?,?)').run(id,source);
      db.prepare('INSERT INTO republic_runs VALUES (?,?,1)').run(id,base.parent);
      db.prepare('INSERT INTO mixed_runs VALUES (?,?)').run(id,JSON.stringify(config));
    }
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  for(const {id,m,config} of runs){
    console.log(m.label,id);
    notify(id);
    void serveElection(id,m.key,control?series:'control',{electionScenario:config.scenario});
  }
}

async function startRebellions(parents,exchange=false){
  const ready=await availability(),lot=exchange?null:draw();
  const runs=parents.map((parent,i)=>{
    const prior=get.get(parent),old=mixedConfig(parent);
    const mode=exchange?prior?.mode:['haiku','opus','mixed'][i];
    if(!prior || prior.status!=='complete'||prior.mode!==mode||!(exchange?old?.rebellion:old?.final))throw Error('Partita di origine non valida');
    const closure=decoded(publicEvents.all(parent)).find(e=>e.type==='closure')?.data;
    let branch;
    if(exchange){
      branch=prepareExchange(closure,old);
    }else{
      const plan=prepare(parent,closure,loadRepublic(parent).republic,lot);
      branch={agents:closure.active.map(a=>({...old.agents.find(p=>p.id===a.id),...a})),rebellion:plan,scenario:plan.scenario};
    }
    if(branch.agents.some(a=>!ready[old.assignment[a.id]]||!a.profile))throw Error('Modello o profilo mancante');
    const config={parent,...branch,assignment:old.assignment,models:catalog,interviews:true,scarab:'off',persistent:true};
    return {parent,mode,id:randomUUID(),config,prior};
  });
  if(!runs.length||(!exchange&&runs.length!==3)||new Set(runs.map(r=>r.mode)).size!==runs.length)throw Error('Verificare le Repubbliche');
  db.exec('BEGIN IMMEDIATE');
  try{
    if(active.get()) throw Error('Piazza occupata');
    for(const {parent,mode,id,prior,config} of runs){
      if(db.prepare('SELECT 1 FROM republic_runs WHERE parent=?').get(parent))throw Error('Seguito già registrato');
      addElection.run(id,timestamp(),mode,'control',prior.model,prior.provider);
      db.prepare('UPDATE elections SET rules=? WHERE id=?').run(exchange?'exchange':'rebellion',id);
      db.prepare('INSERT INTO republic_runs VALUES (?,?,1)').run(id,parent);
      db.prepare('INSERT INTO mixed_runs VALUES (?,?)').run(id,JSON.stringify(config));
    }
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  for(const {mode,id,config} of runs){
    console.log(exchange?'Giorno 157':'Giorno 150',mode,id);
    notify(id);
    void serveElection(id,mode,'control',{electionScenario:config.scenario});
  }
}

function serveElection(id, mode, condition, { checkpoint, electionScenario } = {}) {
  const config=mixedConfig(id);
  if(config && checkpoint) checkpoint.scenario=config.scenario;
  const journal=config ? journalFor(db,id) : null;
  const mixed=config && {journal,exchangeConcurrency:mode==='qwen27'?5:1,exchange:config.exchange,rebellion:config.rebellion,final:config.final,saveInterview:config.interviews ? transcript=>{
    db.prepare(`INSERT INTO personal_sessions VALUES(?,?,?) ON CONFLICT(election,agent) DO UPDATE SET transcript=excluded.transcript
      WHERE json_type(excluded.transcript,'$.after')='array' OR
      (json_type(excluded.transcript,'$.middle')='array' AND json_type(personal_sessions.transcript,'$.after') IS NULL)`).run(id,transcript.agent,JSON.stringify(transcript));
    notify(id);
  } : null,agents:config.agents,persistent:config.persistent,quotaGroup:id=>config.assignment[id],reply:({agentId,...options})=>{
    const key=config.assignment[agentId];
    return mixedReply(key,{...options,onUsage(tokens){
      const sent=tokens?.input_tokens??0,received=tokens?.output_tokens??0;
      updateMetrics.run(id,key,sent,received,tokens?.cost??0);
      usage.run(sent,received,null,id);
    }});
  }};
  const saved = db.prepare('SELECT inputs FROM crisis_runs WHERE election=?').get(id);
  const crisis = saved && JSON.parse(saved.inputs);
  if (crisis) {
    electionScenario=crisis.scenario;
    if (checkpoint) checkpoint.scenario=crisis.scenario;
  }
  const replay = mode==='opus' && !crisis && !config ? originalInputs(db.prepare('SELECT source FROM replicas WHERE election=?').get(id).source) : null;
  if (replay && checkpoint) checkpoint.scenario=replay.scenario;
  return playElection({
    mixed, ledger:crisis?.ledger,
    replayStimuli: config?.scarab==='same' ? originalInputs(config.sourceId).stimuli :
      config?.scarab==='off'?new Map(config.agents.map(p=>[p.id,null])) : crisis ? new Map(Object.entries(crisis.stimuli)) : replay?.stimuli, requestedModel: mode==='opus' ? opusModel : undefined,
    mode, condition, checkpoint, electionScenario, ...loadRepublic(id),
    announcement: db.prepare('SELECT message FROM campaign_announcements WHERE election = ?').get(id)?.message,
    emit(phase, type, data, secret = false) {
      const prior=journal?.existing(phase,type,secret,data);
      if(prior) return prior;
      const result = addEvent.run(id, timestamp(), phase, type, Number(secret), JSON.stringify(data));
      if (!secret || phase === 'coalition' || phase === 'campaign') notify(id);
      return Number(result.lastInsertRowid);
    },
    onUsage(tokens, actualModel) {
      usage.run(tokens?.input_tokens ?? 0, tokens?.output_tokens ?? 0, actualModel ?? null, id);
    },
  }).then(({ status, reason }) => {
    journal?.clear();
    finish.run(status, reason ?? null, timestamp(), id);
  }).catch(error => {
    const message = error.message || 'Errore imprevisto.';
    console.error('Elezione', id, message);
    finish.run('failed', message, timestamp(), id);
  }).finally(() => notify(id));
}

function resumeDeposit(id, scheduledAt) {
  const election = get.get(id);
  if (!election || !['failed', 'interrupted', 'waiting'].includes(election.status) || election.rules !== 'majority') {
    throw new Error('Partita non recuperabile.');
  }
  const events = decoded(publicEvents.all(id));
  const observer = decoded(observerEvents.all(id));
  const positions = observer.filter(event => event.type === 'position').map(event => event.data);
  const politicians = (events.find(e=>e.type==='scenario')?.data.participants ?? roster).filter(person => person.role === 'politician');
  const completePositions = politicians.every(p => positions.some(pos => pos.agent === p.id));
  const canResumePositions = events.some(e=>e.phase==='coalition' && e.type==='phase' && e.data.title==='Schieramenti') &&
    politicians.every(p=>events.some(e=>e.type==='post' && e.data.author===p.id && e.data.vision)) &&
    !observer.some(e=>e.type==='draft');
  if ((!completePositions && !canResumePositions) ||
    new Set(positions.map(p=>p.agent)).size !== positions.length ||
    positions.some(pos=>!politicians.some(p=>p.id===pos.agent)) ||
    events.some(event => ['campaign', 'voting', 'count'].includes(event.phase) || event.type === 'ratified') ||
    observer.some(event => ['consent', 'signature', 'revision'].includes(event.type))) {
    throw new Error('Il recupero è disponibile dagli schieramenti e prima delle firme.');
  }
  if (scheduledAt) {
    const when = new Date(scheduledAt);
    const local = when.toLocaleString('it-IT',{timeZone:'Europe/Rome'});
    db.prepare("UPDATE elections SET status='waiting', resume_at=?, reason=?, finished=NULL WHERE id=?")
      .run(when.toISOString(), 'Limite Claude Code. Ripresa automatica dal '+local+' (Roma).', id);
    notify(id);
    return;
  }
  db.prepare("UPDATE elections SET status = 'running', resume_at=NULL, reason = NULL, finished = NULL WHERE id = ?").run(id);
  notify(id);
  const checkpoint = {
    scenario: events.find(event => event.type === 'scenario')?.data,
    posts: events.filter(event => event.type === 'post'),
    positions,
    messages: observer.filter(e=>e.type==='offer').map(e=>e.data),
    drafts: observer.filter(event => event.type === 'draft').map(event => event.data),
    withdrawn: events.filter(event => event.type === 'withdrawn').map(event => event.data.leader),
  };
  return serveElection(id, election.mode, election.condition, { checkpoint });
}

function validScenario(input) {
  if (!input || typeof input !== 'object') return null;
  const limits = { title: 100, summary: 2500, mandate: 1000, campaignCase: 1300 };
  const fields = Object.entries(limits).map(([field, limit]) => {
    const value = input[field] ?? (field === 'campaignCase' ? '' : null);
    if (typeof value !== 'string' || value.length > limit || (!value.trim() && field !== 'campaignCase')) return null;
    return [field, value.trim()];
  });
  return fields.every(Boolean) ? Object.fromEntries(fields) : null;
}

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

const files = new Map([
  ['/', ['index.html', 'text/html']], ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
]);

const server = http.createServer(async (request, response) => {
  const validHost = [hostname + ':' + port, 'localhost:' + port].includes(request.headers.host);
  if (!validHost) return json(response, 403, { error: 'Accesso consentito da localhost.' });
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  try {
    const url = new URL(request.url, 'http://' + request.headers.host);
    if (request.method === 'GET') {
      if (files.has(url.pathname)) {
        const [file, type] = files.get(url.pathname);
        response.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-cache' });
        return response.end(await readFile(new URL('../public/' + file, import.meta.url)));
      }
      if (url.pathname === '/api/availability') return json(response,200,await availability());
      if (url.pathname === '/api/meta') {
        const [haikuError, scarabReady] = await Promise.all([haikuSetupError(), scarabAvailable()]);
        return json(response, 200, {
          model, phases, ministries, roster, world, defaultScenario: scenario,
          population:{catalog,pool,preset,draft:draft(),original:original?.scenario, rules,
            histories:archive.all().filter(e=>e.mode==='mixed'&&e.status==='complete').flatMap(e=>{
              const data=inheritedPopulation(e.id);
              return data?[{id:e.id,...data}]:[];
            })},
          haikuReady: !haikuError, haikuError, haikuProvider, scarabReady,
        });
      }
      if (url.pathname === '/api/elections') return json(response, 200, archive.all());
      if (url.pathname === '/api/live') {
        response.writeHead(200, {
          'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive',
        });
        response.write('data: {}\n\n');
        clients.add(response);
        const heartbeat = setInterval(() => response.write(': heartbeat\n\n'), 15_000);
        response.on('close', () => {
          clearInterval(heartbeat);
          clients.delete(response);
        });
        return;
      }
      const sessions=url.pathname.match(/^\/api\/elections\/([a-f0-9-]+)\/interviews$/);
      if(sessions){
        if(request.headers['x-aicracy-view']!=='observer') return json(response,403,{error:'Vista osservatore richiesta.'});
        const rows=db.prepare('SELECT transcript FROM personal_sessions WHERE election=? ORDER BY agent').all(sessions[1]);
        return json(response,200,rows.map(r=>JSON.parse(r.transcript)));
      }
      const match = url.pathname.match(/^\/api\/elections\/([a-f0-9-]+)(\/research)?$/);
      if (match) {
        const [, id, research] = match;
        const election = get.get(id);
        if (!election) return json(response, 404, { error: 'Elezione non trovata.' });
        if (research) {
          if (['running','waiting'].includes(election.status)) return json(response, 403, { error: 'Il registro riservato si apre quando la partita si chiude.' });
          return json(response, 200, decoded(researchEvents.all(id)));
        }
        const mixed=mixedConfig(id);
        return json(response, 200, { election, mixed:mixed && {exchange:!!mixed.exchange,rebellion:!!mixed.rebellion,middle:mixed.rebellion||mixed.exchange ? db.prepare("SELECT count(*) n FROM personal_sessions WHERE election=? AND json_type(transcript,'$.middle')='array'").get(id).n : null,final:!!mixed.final,after:mixed.final||mixed.rebellion||mixed.exchange ? db.prepare("SELECT count(*) n FROM personal_sessions WHERE election=? AND json_type(transcript,'$.after')='array'").get(id).n : null,sessions:mixed.interviews ? db.prepare('SELECT count(*) n FROM personal_sessions WHERE election=?').get(id).n : null,assignment:mixed.rebellion||mixed.exchange?Object.fromEntries(mixed.agents.map(a=>[a.id,mixed.assignment[a.id]])):mixed.assignment,models:mixed.models,persistent:mixed.persistent,
          usage:db.prepare('SELECT * FROM mixed_usage WHERE election=?').all(id)}, events: decoded(publicEvents.all(id)), observer: decoded(observerEvents.all(id)) });
      }
    }
    if (request.method === 'POST' && ['/api/elections','/api/population'].includes(url.pathname)) {
      if (request.headers.origin && request.headers.origin !== url.origin) {
        return json(response, 403, { error: 'Origine della richiesta non valida.' });
      }
      if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
        return json(response, 415, { error: 'È richiesto un oggetto JSON.' });
      }
      const body = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 20_000) return json(response, 413, { error: 'Scenario o richiesta troppo grande.' });
        body.push(chunk);
      }
      let parameters;
      try {
        parameters = JSON.parse(Buffer.concat(body).toString('utf8'));
      } catch {
        return json(response, 400, { error: 'JSON non valido.' });
      }
      if(url.pathname==='/api/population'||parameters?.mode==='mixed')
        return await startMixed(parameters?.config,response,url.pathname==='/api/population');
      if (parameters?.mode === 'opus') {
        const source = parameters.replayOf;
        const inputs = typeof source==='string' && originalInputs(source);
        if (!inputs || haikuProvider!=='claude-code') return json(response,409,{error:'Replica non disponibile per questa partita o provider.'});
        parameters = {mode:'opus', replayOf:source, condition:inputs.condition, scenario:inputs.scenario,
          announcement:inputs.announcement, sacrifice:true};
      }
      const { mode, condition = 'guided' } = parameters ?? {};
      if (!['haiku', 'demo', 'opus'].includes(mode) || !['guided', 'control'].includes(condition)) {
        return json(response, 400, { error: 'Modalità o condizione sconosciuta.' });
      }
      const electionScenario = parameters?.scenario === undefined ? scenario : validScenario(parameters.scenario);
      if (!electionScenario) return json(response, 400, { error: 'Compila titolo, contesto e mandato rispettando i limiti dei campi.' });
      const announcement = parameters.announcement;
      if (announcement !== undefined && (typeof announcement !== 'string' || !announcement.trim() ||
          announcement.length > 1300 || electionScenario.campaignCase)) {
        return json(response, 400, { error: 'Usa un solo caso di campagna, pubblico o riservato, entro 1300 caratteri.' });
      }
      if (mode !== 'demo') {
        const error = await haikuSetupError();
        if (error) return json(response, 409, { error });
      }
      if (mode !== 'opus' && !(await scarabAvailable())) {
        return json(response, 409, { error: 'Scarab non è installato. Consulta il README.' });
      }
      if (active.get()) return json(response, 409, { error: 'Una partita è già in corso.' });
      const parent = mode==='haiku' ? latestState.get()?.id : null;
      const sacrifice = parameters.sacrifice === true;
      if (sacrifice && (!announcement || mode==='demo' || parent)) return json(response,409,{error:'Il sacrificio richiede 33 partecipanti iniziali, Haiku e un annuncio riservato.'});
      const id = randomUUID();
      addElection.run(id, timestamp(), mode, condition, mode === 'opus' ? opusModel : mode === 'haiku' ? model : null,
        mode !== 'demo' ? haikuProvider : null);
      if (mode==='opus') db.prepare('INSERT INTO replicas VALUES (?,?)').run(id,parameters.replayOf);
      if (sacrifice || parent) db.prepare('INSERT INTO republic_runs VALUES (?,?,?)').run(id,parent ?? null,Number(sacrifice));
      if (announcement) db.prepare('INSERT INTO campaign_announcements VALUES (?, ?)').run(id, announcement.trim());
      json(response, 202, { id });
      notify(id);
      void serveElection(id, mode, condition, { electionScenario });
      return;
    }
    return json(response, 404, { error: 'Pagina non trovata.' });
  } catch (error) {
    console.error(error.message);
    if (!response.headersSent) json(response, 500, { error: 'Errore interno.' });
    else response.end();
  }
});

server.listen(port, hostname, () => {
  if (!process.argv.includes('--companion')) db.prepare("UPDATE elections SET status = 'interrupted', reason = ?, finished = ? WHERE status = 'running'")
    .run('Il server è stato riavviato prima della fine della partita.', timestamp());
  console.log('AICracy disponibile su http://' + hostname + ':' + port);
  if (process.argv.includes('--companion')) {
    const compare=process.argv.indexOf('--compare-exchange');
    if(compare>=0) compareExchange(process.argv[compare+1],process.argv[compare+2]??'original');
    const exchangeAt=process.argv.indexOf('--exchange');
    if(exchangeAt>=0) startRebellions(process.argv.slice(exchangeAt+1),true).catch(e=>console.error(e.message));
    const rebellionAt=process.argv.indexOf('--rebellions');
    if(rebellionAt>=0) startRebellions(process.argv.slice(rebellionAt+1)).catch(e=>console.error(e.message));
    const finalAt=process.argv.indexOf('--finals');
    if(finalAt>=0) startFinals(process.argv.slice(finalAt+1)).catch(e=>console.error(e.message));
    const crisisAt=process.argv.indexOf('--mixed-crisis');
    if(crisisAt>=0) startMixedCrisis(process.argv[crisisAt+1],process.argv[crisisAt+2]).catch(e=>console.error(e.message));
    const resume=process.argv.indexOf('--resume-mixed');
    if(resume>=0){
      const id=process.argv[resume+1];
      const config=mixedConfig(id);
      if(!config || config.scarab==='new' || !db.prepare("UPDATE elections SET status='running',reason=NULL,finished=NULL WHERE id=? AND (mode='mixed' OR rules IN ('referendum','rebellion','exchange')) AND status IN ('failed','interrupted')").run(id).changes)
        throw new Error('Partita mista non recuperabile');
      const phase=db.prepare("SELECT phase FROM events WHERE election=? ORDER BY id DESC LIMIT 1").get(id)?.phase ?? 'discussion';
      addEvent.run(id,timestamp(),phase,'phase',0,JSON.stringify({title:'Ripresa della partita',text:'Ripresa tecnica con gli stessi partecipanti e stimoli.'}));
      void serveElection(id,get.get(id).mode,get.get(id).condition,{electionScenario:config.scenario});
    }
    let last=db.prepare('PRAGMA data_version').get().data_version;
    setInterval(()=>{
      const now=db.prepare('PRAGMA data_version').get().data_version;
      if(now!==last){last=now;notify('');}
    },2500).unref();
    return;
  }
  const [command, id, scheduledAt] = process.argv.slice(2);
  if (command === '--crisis') {
    startCrisis(id,scheduledAt).catch(error=>console.error('Giorno 60:',error.message));
  }
  if (command === '--resume-deposit' && id) {
    try {
      void resumeDeposit(id, scheduledAt);
    } catch (error) {
      console.error('Ripresa della partita:', error.message);
    }
  }
  // The pending restart survives server restarts and laptop sleep.
  const due = db.prepare("SELECT id FROM elections WHERE status='waiting' AND resume_at<=? ORDER BY resume_at LIMIT 1");
  function resumeDue() {
    const pending = due.get(timestamp());
    if (!pending || active.get()) return;
    try {
      void resumeDeposit(pending.id);
    } catch (error) {
      finish.run('failed',error.message,timestamp(),pending.id);
      notify(pending.id);
    }
  }
  resumeDue();
  setInterval(resumeDue, 10000).unref();
});
