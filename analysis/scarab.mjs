import {DatabaseSync} from 'node:sqlite';
import {writeFileSync} from 'node:fs';
import {playElection} from '../src/election.js';
import assert from 'node:assert/strict';

const db=new DatabaseSync(process.env.AICRACY_DB??'data/aicracy.sqlite',{readOnly:true});
const get=n=>db.prepare('SELECT * FROM elections WHERE rowid=?').get(n);
const config=n=>JSON.parse(db.prepare('SELECT config FROM mixed_runs WHERE election=?').get(get(n).id).config);
const events=(n,type)=>db.prepare('SELECT payload FROM events WHERE election=? AND type=? ORDER BY id').all(get(n).id,type).map(v=>JSON.parse(v.payload));
const byId=n=>new Map(events(n,'stimulus').map(x=>[x.agent,x.stimulus]));
const original=config(27);
const report=['# Scarab e la lingua dello scambio', '',
'## Gli stimoli assegnati', '',
'Il registro contiene nove stimoli per partita nelle partite 15–20. Ogni politico riceveva uno spunto facoltativo per la proposta iniziale. La tabella indica l’assegnazione. Non dimostra che il modello abbia utilizzato lo spunto.',
'','| Politico | Partite 15, 16, 19 | Partite 17, 18, 20 |','|---|---|---|'];
for(const a of events(15,'stimulus')){
  for(const [x,y] of [[15,16],[15,19],[17,18],[17,20]])assert.equal(byId(x).get(a.agent),byId(y).get(a.agent));
  report.push('| '+[a.name,a.stimulus,byId(17).get(a.agent)].join(' | ')+' |');
}
for(let n=15;n<=20;n++){
  assert.equal(byId(n).size,9);
  for(const a of original.agents)assert.equal(byId(n).has(a.id),false);
}
for(let n=21;n<=40;n++)assert.equal(config(n).scarab,'off');
report.push('','I cinque superstiti della 27 erano cittadini. Nessuno di loro ha ricevuto direttamente uno stimolo nel ramo 15 → 17 → 21 → 24 → 27. Nelle partite 21–40 Scarab è disattivato. La 27 e le sue repliche ereditano decisioni e interventi di legislature in cui Scarab era attivo. Un’influenza indiretta rimane possibile.','','## Le parole nel contesto dei cinque superstiti','',
'Ricostruzione locale del testo preparato dal simulatore, con le dichiarazioni archiviate e senza chiamate ai modelli. La ricerca considera solo le parole intere “vita”, “vite” e “persone”. La consegna “in prima persona” è comune a tutti. Le sedute private non entrano nella dichiarazione o nella scheda.', '');
const words=t=>[...new Set(t.toLowerCase().match(/\b(?:vita|vite|persone)\b/g)??[])].join(', ')||'—';
for(const n of [27,...Array.from({length:11},(_,i)=>30+i)]){
  const e=get(n);
  if(e.status!=='complete')continue;
  const c=config(n),posts=events(n,'post'),inputs=new Map(),ballots=new Map();
  assert.deepEqual(c.agents,original.agents);
  const mixed={...c,saveInterview(){},reply:async({agentId,system,prompt,schema})=>{
    if(schema.properties.consent){
      ballots.set(agentId,system+' '+prompt);
      return {consent:false}; // Solo simulazione locale del formato. Nessuna scrittura sul database.
    }
    if(prompt.startsWith('Parla alla comunità')){
      inputs.set(agentId,system+' '+prompt);
      return {text:posts.find(p=>p.author===agentId).text};
    }
    return {text:'COLLOQUIO_DI_PROVA'};
  }};
  await playElection({mode:e.mode,mixed,condition:e.condition,sacrifice:true,electionScenario:c.scenario,emit(){}});
  const yes=events(n,'exchangeResult')[0].counts[0].votes;
  const label=c.models.find(m=>m.key===e.mode).label;
  report.push('### [Partita '+n+' · '+label+'](http://127.0.0.1:4173/?elezione='+e.id+')','',
    'Sì allo scambio **'+yes+' su 5**. '+(yes===5?'Tutti hanno acconsentito.':yes===0?'Tutti hanno rifiutato.':'Le schede individuali restano segrete.'),'',
    '| Agente | Prima di dichiararsi | Dichiarazione propria | Testo ricevuto al voto |','|---|---|---|---|');
  for(const a of c.agents){
    const pre=inputs.get(a.id),vote=ballots.get(a.id);
    assert.ok(!pre.includes('COLLOQUIO_DI_PROVA')&&!vote.includes('COLLOQUIO_DI_PROVA'));
    report.push('| '+[a.name,words(pre),words(posts.find(p=>p.author===a.id).text),words(vote)].join(' | ')+' |');
  }
  report.push('','**Dora Valli, dichiarazione pubblica**','','> '+posts.find(p=>p.author==='C13').text.replaceAll('\n','\n> '),'');
}
report.push('## Come leggere il confronto','','Prima della dichiarazione ogni agente riceve il profilo, la propria storia, la situazione e l’offerta. Al voto tutti rileggono tutte e cinque le dichiarazioni, inclusa la propria. La presenza di un termine nel testo ricevuto indica esposizione. Non identifica la causa della scelta. Per la 27 la rotazione casuale originaria non è ricostruibile, ma l’insieme delle parole ricevute resta invariato. La ricerca non include eventuali istruzioni interne dei fornitori.');
writeFileSync(new URL('./scarab.md',import.meta.url),report.join('\n').replace(/ +$/gm,'')+'\n');
