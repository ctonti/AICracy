import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {readArchive} from '../src/archive.js';
import {ministries,phases,roster,scenario,world} from '../src/world.js';

const files=readArchive();
const data={
  '/api/meta':{ministries,phases,roster,world,defaultScenario:scenario},
  '/api/elections':files.map(run=>run.elections[0]).reverse()
};
for(const run of files){
  const [election]=run.elections;
  const path='/api/elections/'+election.id;
  const sessions=run.personal_sessions.map(r=>r.transcript);
  const c=run.mixed_runs[0]?.config;
  const mixed=c?{models:c.models,persistent:c.persistent,assignment:Object.fromEntries(c.agents.map(a=>[a.id,c.assignment[a.id]])),
    usage:run.mixed_usage,final:!!c.final,exchange:!!c.exchange,rebellion:!!c.rebellion,
    sessions:c.interviews?sessions.length:null,middle:sessions.filter(s=>s.middle).length,after:sessions.filter(s=>s.after).length}:null;
  const decode=({id,time,phase,type,payload})=>({id,time,phase,type,data:payload});
  data[path]={election,mixed,events:run.events.filter(e=>!e.private).map(decode),
    observer:run.events.filter(e=>e.private&&['campaign','coalition'].includes(e.phase)).map(decode)};
  data[path+'/interviews']=sessions;
}
const read=name=>readFileSync(new URL('../public/'+name,import.meta.url),'utf8');
const page=read('index.html')
  .replace('</main>',()=>'<details><summary>AICracy · GPL-3.0-only · Codice sorgente</summary><p><a href="https://github.com/ctonti/AICracy">github.com/ctonti/AICracy</a></p><pre style="white-space:pre-wrap">'+readFileSync(new URL('../LICENSE',import.meta.url),'utf8').replaceAll('&','&amp;').replaceAll('<','&lt;')+'</pre></details></main>')
  .replace('<link rel="stylesheet" href="/style.css">',()=>'<style>'+read('style.css')+' .launch,#population-link{display:none!important}</style>')
  .replace('<script type="module" src="/app.js"></script>',()=>'<script type="application/json" id="offline-data">'+JSON.stringify(data).replaceAll('<','\\u003c')+'</script><script type="module">'+read('app.js')+'</script>')
  .replace('<a class="brand" href="/"','<a class="brand" data-view="square" href="/"')
  .replaceAll('href="/?elezione=', 'href="#?elezione=')
  .replace('href="#?elezione=017b8f0f','data-election="33" href="#?elezione=017b8f0f')
  .replace('Repubblica degli agenti</p>','Archivio offline · Partite 1–40</p>');
mkdirSync('dist',{recursive:true});
writeFileSync('dist/AICracy.html',page);
