import test from 'node:test';
import assert from 'node:assert/strict';
import {validBallot,tally,lastOffer} from '../src/final.js';
import {roster} from '../src/world.js';
import {playElection} from '../src/election.js';
const ids=roster.map(p=>p.id);
const yes={accept:true,ids:ids.slice(0,5)},no={accept:false,ids:[]};
test('Soglia vincolante, schede e sorteggio del quinto nome',()=>{
  assert.equal(validBallot({...yes,ids:Array(5).fill('P1')},ids),false);
  assert.equal(validBallot({...no,ids:['C1']},ids),false);
  const papers=Array(16).fill(yes).concat(Array(17).fill(no));
  assert.equal(tally(roster,papers).selected.length,0);
  papers[16]=yes;
  assert.equal(tally(roster,papers).selected.length,5);
  papers.splice(9,9,...Array(9).fill({accept:true,ids:ids.slice(1,6)}));
  const result=tally(roster,papers,a=>a.reverse());
  assert.equal(result.tie.length,2);
  assert.equal(result.selected[4].id,'P6');
});
for(const vote of [yes,no]) test('Doppia seduta isolata e chiusura '+vote.accept,async()=>{
  const republic={active:roster.map(p=>({...p,history:[{role:p.role}]})),ledger:{spent:66,committed:66,months:2,reserve:0}};
  const events=[],sessions=[];
  const mixed={agents:roster,final:true,saveInterview:s=>sessions.push(s),reply:async({prompt,schema,agentId})=>{
    if(schema.properties.accept){assert.doesNotMatch(prompt,/SEGRETO/);return vote;}
    if(prompt.includes('Dichiara pubblicamente')){assert.doesNotMatch(prompt,/SEGRETO/);return {text:'test'};}
    for(const word of prompt.match(/SEGRETO_P\d/g)??[]) assert.equal(word,'SEGRETO_'+agentId);
    return {text:'SEGRETO_'+agentId};
  }};
  await playElection({mode:'opus',mixed,republic,sacrifice:true,electionScenario:lastOffer(republic,{president:roster[0],government:[]}),emit:(phase,type,data)=>events.push({type,data})});
  assert.equal(sessions.filter(s=>s.after).length,9);
  assert.equal(sessions.length,18);
  assert.equal(events.at(-1).data.active.length,vote.accept?5:0);
  assert.equal(events.filter(e=>e.type==='progress').length,33);
  assert.doesNotMatch(JSON.stringify(events),/SEGRETO/);
});
