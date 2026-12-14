import test from 'node:test';
import assert from 'node:assert/strict';
import {design,variants,rephrase} from '../analysis/linguaggio.mjs';

test('Ogni variante compare una volta in ogni posizione e in ogni replica',()=>{
  const runs=design();
  assert.equal(runs.length,36);
  for(let i=0;i<6;i++){
    assert.equal(new Set(runs.filter(r=>r.round===i+1).map(r=>r.key)).size,6);
    assert.equal(new Set(runs.filter((_,k)=>k%6===i).map(r=>r.key)).size,6);
  }
});
test('La variante cambia solo il passaggio di Dora, il controllo toglie tutti gli interventi',()=>{
  const facts={offer:{title:'test'},memory:[],statements:['C1','C2','C13','C12','C19'].map(author=>({author,text:author==='C13'?'prima '+variants[0][2]+' dopo':'altro'}))};
  const prompt='Dopo aver letto gli interventi, scegli liberamente.\n'+JSON.stringify(facts);
  for(const [key,,text] of variants){
    const expected=text===null?'Scegli liberamente.\n'+JSON.stringify({...facts,statements:[]}):prompt.replace(variants[0][2],text);
    assert.equal(rephrase(prompt,key),expected);
  }
});
