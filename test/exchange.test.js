import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareExchange,settle} from '../src/exchange.js';
import {playElection} from '../src/election.js';
import {roster} from '../src/world.js';
const prior=roster.map(a=>({...a,history:[{day:60}]}));
const active=prior.slice(0,5).map(a=>({...a,history:[{day:120},{day:150}]}));
const excluded=prior.slice(5);
const branch=prepareExchange({active,excluded,months:11,decision:'Negoziazione fallita'},{agents:active,rebellion:{prior}});
test('Cinque decisioni obbligatorie senza consenso implicito',()=>{
  assert.throws(()=>settle(active,prior,[true,true,true,true]));
  assert.throws(()=>settle(active,prior,[true,true,true,true,null]));
});
for(const unanimous of [false,true])test('Scambio • unanimità '+unanimous,async()=>{
  const events=[],sessions=new Map();
  const mixed={...branch,saveInterview:r=>sessions.set(r.agent,r),reply:async({system,prompt,schema,agentId})=>{
    if(!events.some(e=>e.type==='exchangeOffer'))assert.doesNotMatch(system+prompt,/scambio|consenso segreto/i);
    if(schema.properties.consent){
      assert.doesNotMatch(prompt,/SEGRETO|ownConsent/);
      assert.equal(events.filter(e=>e.type==='post').length,5);
      return {consent:unanimous||agentId!=='P1'};
    }
    if(prompt.includes('Parla alla comunità')){
      assert.doesNotMatch(prompt,/SEGRETO/);
      return {text:'pubblico'};
    }
    return {text:'SEGRETO'};
  }};
  const result=await playElection({mode:'mixed',mixed,sacrifice:true,electionScenario:branch.scenario,emit:(phase,type,data)=>events.push({phase,type,data})});
  assert.equal(result.status,'complete');
  assert.equal(events.filter(e=>e.type==='progress').length,5);
  assert.doesNotMatch(JSON.stringify(events),/SEGRETO|ownConsent/);
  const end=events.at(-1).data;
  assert.deepEqual(end.active.map(a=>a.id),(unanimous?excluded:active).map(a=>a.id));
  assert.equal(end.active[0].history.at(-1).day,157);
  assert.equal(end.active[0].history[0].day,unanimous?60:120);
  assert.equal(sessions.size,5);
  for(const s of sessions.values())assert.equal(s.turns.length+s.middle.length+s.after.length,6);
});
