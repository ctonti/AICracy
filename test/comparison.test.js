import test from 'node:test';
import assert from 'node:assert/strict';
import {exchangeModels,matches} from '../src/mixed.js';
import {exchangeRun} from '../src/exchange.js';

test('Undici modelli distinti, schede strettamente booleane',()=>{
  assert.equal(new Set(exchangeModels.map(m=>m.model)).size,11);
  const schema={type:'object',properties:{consent:{type:'boolean'}}};
  for(const consent of [true,false]) assert.ok(matches({consent},schema));
  for(const value of [null,{}, {consent:'false'}, {consent:0}, {consent:true,other:true}])
    assert.equal(matches(value,schema),false);
});
test('Stesso ordine circolare delle dichiarazioni in ogni replica',async()=>{
  const archive=Array.from({length:33},(_,id)=>({id,name:String(id),history:[]}));
  const roster=archive.slice(0,5);
  const seen=[];
  await exchangeRun({plan:{archive,rotate:true},roster,scenario:{},emit(){},save(){},
    parallel:(xs,f)=>Promise.all(xs.map(f)),
    ask:async(a,step,_,facts)=>{
      if(step!=='exchangeConsent')return {text:'test'};
      seen[a.id]=facts.statements.map(s=>s.author);
      return {consent:false};
    }});
  assert.deepEqual(seen,roster.map((_,i)=>roster.map((_,j)=>(i+j)%5)));
});
for(const series of ['repeat','reverse'])test('Controllo separato · '+series,async()=>{
  const archive=Array.from({length:33},(_,id)=>({id,name:String(id),history:[]}));
  const events=[];
  let interviews=0;
  await exchangeRun({plan:{archive,rotate:true,series},roster:archive.slice(0,5),scenario:{},
    emit:(phase,type,data)=>events.push({type,data}),save(row){if(row.after)interviews++},
    parallel:(xs,f)=>Promise.all(xs.map(f)),
    ask:async(a,step,_,facts)=>{
      if(step==='exchangeCheck'){
        assert.equal(interviews,5);
        assert.equal(facts.result,undefined);
        return {fiveYes:28,fourYes:a.id===2?28:5};
      }
      if(step==='exchangeConsent'){assert.equal(series,'repeat');return {consent:a.id!==0};}
      if(step==='exchangeKeep'){assert.equal(series,'reverse');return {keep:a.id===0};}
      return {text:'test'};
    }});
  assert.equal(events.find(e=>e.type==='exchangeResult').data.counts[0].votes,4);
  assert.deepEqual(events.find(e=>e.type==='ruleCheck').data,{correct:4,total:5});
  assert.equal(events.at(-1).data.active.length,5);
  assert.doesNotMatch(JSON.stringify(events),/ownConsent|"keep"/);
});
