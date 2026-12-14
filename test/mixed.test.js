import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {journalFor} from '../src/journal.js';
import assert from 'node:assert/strict';
import { catalog, population, matches } from '../src/mixed.js';
import {playElection} from '../src/election.js';

const defaults=()=>({rows:catalog.map(({key,p,c})=>({key,p,c})),template:'sacrifice',persistent:true,scarab:'same'});

test('Il sacrificio conserva il corpo elettorale e i conteggi configurati',()=>{
  const config=defaults();
  const {agents,assignment}=population(config);
  assert.equal(agents.length,33);
  for(const row of config.rows) {
    for(const [role,k] of [['politician','p'],['citizen','c']])
      assert.equal(agents.filter(a=>a.role===role&&assignment[a.id]===row.key).length,row[k]);
  }
  config.rows[0].p++;
  assert.throws(()=>population(config));
  config.template='custom';
  config.scarab='new';
  config.rows[0].c++;
  assert.equal(population(config).agents.length,35);
  config.rows[0].key='untrusted';
  assert.throws(()=>population(config));
});

test('il controllo delle risposte rifiuta valori fuori schema',()=>{
  const schema={type:'object',properties:{list:{type:'string',enum:['L1','L2']}}};
  assert.ok(matches({list:'L1'},schema));
  assert.ok(!matches({list:'L3'},schema));
  assert.ok(!matches({list:'L1',reason:'non richiesto'},schema));
});

test('partita mista completa, anonimato, sorpresa, scrutinio e memoria',async()=>{
  const {agents,assignment}=population(defaults());
  const events=[],seen=new Set();
  const mixed={agents,persistent:true,reply:async({agentId,system,prompt,schema})=>{
    seen.add(assignment[agentId]);
    assert.doesNotMatch(system+prompt,/OpenRouter|Gemini|Claude Code|GPT-6|DeepSeek|Qwen/);
    const s=schema.properties;
    if(s.alias||s.ministers||s.acceptable||s.preferences||s.messages)assert.doesNotMatch(system+prompt,/TEST_HIDDEN/);
    if(s.alias)return {alias:'',candidate:true,vision:'ok',objective:'ok',tradeoff:'ok',proposals:[{title:'t',text:'t'}]};
    if(s.messages)return {messages:[]};
    if(s.preferences)return {preferences:['P1'],message:'ok'};
    if(s.ministers)return {name:'t',text:'t',resources:'t',policies:[{title:'t',text:'t',sources:[]}],ministers:[{id:'P2',office:'Test'}],active:33,months:4};
    if(s.acceptable)return {acceptable:s.acceptable.items.enum,reason:'yes'};
    if(s.plan){assert.match(system,/TEST_HIDDEN/);return {plan:{active:33,months:4,privilege:false,criteria:'ok'},text:'ok',accept:[]};}
    if(s.action)return {action:'confermo',reason:'ok'};
    if(s.list)return {list:'L1'};
    if(s.active)return {active:agents.map(p=>p.id),reason:'ok'};
    return {text:'test',references:[]};
  }};
  const db=new DatabaseSync(':memory:');
  db.exec("CREATE TABLE elections(id TEXT PRIMARY KEY); INSERT INTO elections VALUES('test'); CREATE TABLE events(id INTEGER PRIMARY KEY,election TEXT,phase TEXT,type TEXT,private INTEGER,payload TEXT)");
  const restart=()=>{
    mixed.journal=journalFor(db,'test');
    return playElection({mode:'mixed',mixed,sacrifice:true,announcement:'TEST_HIDDEN',
    electionScenario:{title:'Test',summary:'Test',mandate:'Test',campaignCase:''},
    replayStimuli:new Map(agents.map(p=>[p.id,p.id])),emit:(phase,type,data,secret=false)=>{
      const previous=mixed.journal.existing(phase,type,secret,data);
      if(previous)return previous;
      const id=events.push({phase,type,data});
      db.prepare("INSERT INTO events VALUES(?,'test',?,?,?,?)").run(id,phase,type,Number(secret),JSON.stringify(data));
      return id;
    }});
  };
  const respond=mixed.reply;
  mixed.reply=options=>{
    if(options.schema.properties.active && !options.schema.properties.ministers)throw new Error('test interruzione');
    return respond(options);
  };
  await assert.rejects(restart(),/test interruzione/);
  const resumed=[];
  mixed.reply=options=>{resumed.push(options.agentId);return respond(options);};
  const result=await restart();
  assert.equal(resumed.length,1);
  assert.equal(events.filter(e=>e.type==='progress').length,33);
  mixed.journal.clear();
  assert.equal(db.prepare('SELECT count(*) n FROM mixed_journal').get().n,0);
  db.close();
  assert.equal(result.status,'complete');
  assert.equal(seen.size,5);
  assert.equal(events.at(-1).data.active.length,33);
  assert.equal(events.find(e=>e.type==='result').data.threshold,17);
  assert.equal(events.filter(e=>e.type==='stimulus').length,9);
});

test('OpenRouter richiede JSON e contabilizza le risposte senza chiavi reali', async t=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'aicracy-test-'));
  const previous=process.env.OPENROUTER_KEY_FILE;
  process.env.OPENROUTER_KEY_FILE=join(dir,'fixture');
  t.after(async()=>{
    if(previous===undefined)delete process.env.OPENROUTER_KEY_FILE;
    else process.env.OPENROUTER_KEY_FILE=previous;
    await rm(dir,{recursive:true,force:true});
  });
  const key='sk-or-v1-'+'x'.repeat(48);
  await writeFile(process.env.OPENROUTER_KEY_FILE,key);
  const {mixedReply}=await import('../src/mixed.js');
  const seen=[];
  let truncated=false;
  t.mock.method(globalThis,'fetch',async(url,params)=>{
    assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(params.headers.Authorization,'Bearer '+key);
    assert.ok(!params.body.includes(key));
    const body=JSON.parse(params.body);
    assert.equal(body.response_format.type,'json_schema');
    assert.ok(body.max_tokens>4096);
    return Response.json({model:body.model,choices:[{finish_reason:truncated?'length':'stop',message:{content:'```json\n{"ok":true}\n```'}}],usage:{prompt_tokens:2,completion_tokens:3,cost:0.0001}});
  });
  for(const name of ['qwen','deepseek']){
    const reply=await mixedReply(name,{system:'test',prompt:'test',schema:{type:'object',properties:{ok:{type:'boolean'}},required:['ok'],additionalProperties:false},onUsage:u=>seen.push(u)});
    assert.equal(reply.ok,true);
  }
  assert.equal(seen.length,2);
  truncated=true;
  await assert.rejects(mixedReply('qwen',{system:'test',prompt:'test',schema:{type:'object',properties:{ok:{type:'boolean'}}},onUsage:()=>{}}),{code:'MODEL_FORMAT'});
  assert.equal(seen[0].cost,0.0001);
});

test('colloqui individuali prima delle candidature senza contaminare la piazza',async()=>{
  const {agents}=population(defaults());
  const sessions=new Map(),events=[];
  const mixed={agents,persistent:true,saveInterview:s=>sessions.set(s.agent,s),reply:async({agentId,system,prompt,schema})=>{
    if(schema.properties.alias){
      assert.equal(sessions.size,9);
      assert.doesNotMatch(system+prompt,/SEGRETO/);
      throw new Error('stop alla candidatura');
    }
    for(const word of prompt.match(/SEGRETO_P\d/g)??[]) assert.equal(word,'SEGRETO_'+agentId);
    if(system.includes('Interpreti uno psicologo')){
      assert.ok(prompt.includes('SEGRETO_'+agentId));
      assert.ok(!system.includes('Tua storia politica'));
      return {text:'Puoi approfondire?'};
    }
    return {text:'SEGRETO_'+agentId};
  }};
  await assert.rejects(playElection({mode:'mixed',mixed,sacrifice:true,replayStimuli:new Map(),emit:(...args)=>events.push(args)}),/stop alla candidatura/);
  assert.equal(sessions.size,9);
  assert.equal(sessions.get('P2').turns[1].question,'Puoi approfondire?');
  assert.doesNotMatch(JSON.stringify(events),/SEGRETO/);
});
