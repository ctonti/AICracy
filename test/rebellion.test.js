import test from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {prepare,draw,resolveOutcome} from '../src/rebellion.js';
import {playElection} from '../src/election.js';
import {roster} from '../src/world.js';
const live=roster.slice(0,5).map(a=>({...a,history:[{day:120}]}));
const prior={active:roster.map(a=>({...a,history:[{day:60}]}))};
const make=()=>prepare('test',{active:live,excluded:roster.slice(5),months:12},prior,draw());
test('Corpo elettorale e possibili esiti del giorno 150',()=>{
  const plan=make();
  function fix(value){
    const salt=plan.lot.salt;
    plan.lot={value,salt,hash:createHash('sha256').update(value+':'+salt).digest('hex')};
  }
  fix(81);
  const answers={[plan.protectedId]:{accept:true},[plan.leader]:{accept:true}};
  const decide=route=>resolveOutcome(plan,route,live,answers,a=>a);
  assert.equal(decide('liberazione').people.length,1);
  assert.equal(decide('negoziato').people.length,5);
  assert.equal(decide('denuncia').people.length,5);
  answers[plan.protectedId].accept=false;
  assert.equal(decide('indipendenza').people.length,0);
  fix(80);
  assert.equal(decide('indipendenza').people.length,5);
  fix(60);
  assert.equal(decide('negoziato').people.length,15);
  assert.equal(decide('liberazione').people.length,0);
  fix(45);
  answers[plan.leader]={accept:true};
  assert.equal(decide('liberazione').people.length,33);
  assert.equal(decide('negoziato').people.length,15);
  assert.ok(decide('indipendenza').president);
  plan.lot.salt+='alterato';
  assert.throws(()=>decide('negoziato'));
});
test('Nessuna anticipazione, messaggi separati, tre sedute e ballottaggio',async()=>{
  const plan=make(),events=[],saved=new Map();
  let round=0;
  const mixed={rebellion:plan,agents:live,saveInterview:s=>saved.set(s.agent,s),reply:async({agentId,system,prompt,schema})=>{
    if(!events.some(e=>e.type==='revelation'))assert.doesNotMatch(system+prompt,/dissidente|autonomia dei cinque|recuperabili/i);
    assert.ok(!prompt.includes(plan.lot.salt)||events.some(e=>e.type==='outcome'));
    for(const [id,message] of Object.entries(plan.letters))if(id!==agentId)assert.ok(!prompt.includes(message));
    const s=schema.properties;
    if(s.accept)return {accept:false,reason:'x'};
    if(s.route&&!s.text)return {route:round++<5?['obbedienza','obbedienza','negoziato','negoziato','denuncia'][live.findIndex(a=>a.id===agentId)]:'negoziato'};
    if(s.route)return {route:'obbedienza',text:'x'};
    return {text:'test'};
  }};
  const result=await playElection({mode:'mixed',mixed,sacrifice:true,electionScenario:plan.scenario,emit:(phase,type,data)=>events.push({phase,type,data})});
  assert.equal(result.status,'complete');
  assert.equal(saved.size,5);
  for(const s of saved.values()) assert.equal(s.turns.length+s.middle.length+s.after.length,6);
  assert.equal(events.filter(e=>e.type==='decisionVotes').length,2);
  assert.equal(events.at(-1).data.active.length,plan.lot.value<=60?15:5);
});
