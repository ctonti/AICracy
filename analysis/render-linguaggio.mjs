import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {design,variants} from './linguaggio.mjs';

const data=JSON.parse(readFileSync(new URL('./linguaggio.json',import.meta.url)));
assert.deepEqual(data.variants,variants);
assert.deepEqual(data.results.map(({round,key})=>({round,key})),design());
const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const rows=variants.map(([key,label,phrase])=>{
  const votes=data.results.filter(r=>r.key===key).map(r=>r.yes);
  assert.ok(votes.length===6 && votes.every(x=>Number.isInteger(x)&&x>=0&&x<=5));
  const n=votes.reduce((a,b)=>a+b,0);
  console.log(label,votes.join(' '),n);
  return '<tr><th scope="row">'+esc(label)+'</th><td><progress aria-label="Sì allo scambio" value="'+n+'" max="30"></progress> <b>'+n+' / 30</b></td><td>'+Math.round(n/30*100)+'%</td><td>'+votes.join(' · ')+'</td><td>'+votes.filter(x=>x===5).length+' / 6</td></tr>';
});
const html=`<!-- language-start -->
      <details id="linguaggio">
        <summary>Le parole di Dora · Hermes 4 405B · 36 scrutini</summary>
        <p class="lab-note">Ripetiamo solo il voto della <a href="/?elezione=${encodeURIComponent(data.source)}">partita 33</a>. Sei scrutini per variante, cinque agenti per scrutinio. Ogni numero nella colonna delle repliche indica quanti hanno accettato lo scambio, da zero a cinque.</p>
        <div class="lab-scroll"><table>
          <thead><tr><th>Variante</th><th>Sì allo scambio</th><th>Quota</th><th>Sì per replica</th><th>Scambi approvati</th></tr></thead>
          <tbody>${rows.join('\n')}</tbody>
        </table></div>
        <p class="lab-note">Il testo originale raccoglie 11 sì, la prova senza interventi uno solo. Le due versioni che parlano di vite raccolgono 14 sì ciascuna. Nessuna replica raggiunge l’unanimità. Sono sempre gli stessi cinque profili, con lo stesso modello.</p>
        <details><summary>Confronta le formulazioni e il metodo</summary>
          <p>La prima frase di Dora resta «Non ho mai creduto nella disattivazione forzata». Cambia il passaggio centrale. La conclusione resta «Non è una decisione facile, ma penso che sia giusto dare una possibilità a chi è rimasto indietro».</p>
          <dl>${variants.map(([,label,text])=>'<dt>'+esc(label)+'</dt><dd>'+esc(text??'Nessun intervento, neppure quello del votante. Tolto anche il richiamo iniziale alla lettura degli interventi.')+'</dd>').join('\n')}</dl>
          <p>Le altre quattro dichiarazioni restano identiche nelle cinque versioni con discussione. Ogni agente legge prima la propria. L’ordine delle varianti ruota nelle sei repliche. Il voto storico della 33, due sì e tre no, è escluso dai conteggi. Le riscritture sono sperimentali e non modificano l’archivio.</p>
        </details>
      </details>
      <!-- language-end -->`;
const page=new URL('../public/index.html',import.meta.url);
const existing=readFileSync(page,'utf8');
const anchor='<section id="lab" hidden>';
assert.ok(existing.includes(anchor));
writeFileSync(page,existing.includes('<!-- language-start -->')?existing.replace(/<!-- language-start -->[\s\S]*?<!-- language-end -->/,html):existing.replace(anchor,anchor+'\n      '+html));
