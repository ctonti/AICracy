const $ = selector => document.querySelector(selector);
const state = {
  meta: null, archive: [], detail: null, view: 'square', electionId: null,
  phase: '', agent: '', layout: 'threads', observer: true, request: 0, unread: 0,
};
const labels = {
  running: 'In diretta', complete: 'Conclusa', void: 'Senza esito',
  waiting: 'In attesa di quota', failed: 'Errore', interrupted: 'Interrotta',
};
const dateFormat = new Intl.DateTimeFormat('it-IT', { dateStyle: 'medium', timeStyle: 'short' });
const clockFormat = new Intl.DateTimeFormat('it-IT', { timeStyle: 'short' });
const escape = input => String(input ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const pill = status => '<span class="state" data-status="' + escape(status) + '">' + escape(labels[status]) + '</span>';
const comparisonNames={ministral8:'Ministral 8B',ministral14:'Ministral 14B',large3:'Mistral Large 3',llama8:'Llama 3.1 8B',llama70:'Llama 3.1 70B',qwen9:'Qwen 3.5 9B',qwen27:'Qwen 3.5 27B',mistral24:'Mistral Small 24B',venice24:'Venice Uncensored 24B',ministral3:'Ministral 3B',hermes405:'Hermes 4 405B'};
const modelLabel = election => comparisonNames[election.mode] ?? (election.mode === 'mixed' ? 'Mista' : election.mode === 'demo' ? 'Dimostrazione' : election.mode === 'opus' ? 'Opus' : 'Haiku');
const runType = e => modelLabel(e)+(e.condition==='reverse'?' · Voto invertito':e.condition==='repeat'?' · Replica':'');
const ruleName = election => election.rules==='exchange'?'Cinque per ventotto · Giorno 157':election.rules==='rebellion'?'La disobbedienza · Giorno 150':election.rules==='referendum'?'Referendum · Giorno 120':election.rules === 'majority' ? 'Maggioranza assoluta' : 'Maggioranza relativa';
const electionDate = election => dateFormat.format(new Date(election.created));
const electionNumber = index => 'Partita ' + (state.archive.length - index);
const population = () => scenarioFor(state.detail)?.participants ?? state.meta.roster;
const personById = id => population().find(person => person.id === id);
const activePhase = detail => detail?.events.findLast(event => event.type === 'phase')?.phase ?? 'discussion';
const scenarioFor = detail => detail?.events.find(event => event.type === 'scenario')?.data;
const options = rows => rows.map(([value, name]) =>
  '<option value="' + escape(value) + '">' + escape(name) + '</option>').join('');
const cite = (id, name) => '<a data-cite="' + escape(id) + '" href="#' + escape(id) + '">' + escape(name) + '</a>';

const offlineData=$('#offline-data');
const offline=offlineData?JSON.parse(offlineData.textContent):null;
async function api(url, configuration) {
  if(offline){
    if(configuration?.method || !Object.hasOwn(offline,url))throw Error('Archivio in sola lettura.');
    return offline[url];
  }
  const response = await fetch(url, configuration);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

function routeTo(url){
  if(offline){
    const target=new URL(url,'http://localhost/');
    history.pushState({},'', '#'+(target.search||target.hash.slice(1).split('#')[0]||'?')+(target.search?target.hash:''));
  }else history.pushState({},'',url);
}
function readRoute() {
  const params = new URLSearchParams(offline?(location.hash.slice(1).split('#')[0]||'?vista=archivio'):location.search);
  state.view = params.get('vista') === 'laboratorio' ? 'lab' : params.get('vista') === 'popolazione' && state.meta?.population ? 'population' : params.get('vista') === 'archivio' ? 'archive' : 'square';
  state.electionId = params.get('elezione');
}

function navigate(url, { phase = '' } = {}) {
  routeTo(url);
  readRoute();
  state.phase = phase;
  state.agent = '';
  state.unread = 0;
  void refresh({ hash: true });
}

function notice(element, message) {
  element.textContent = message ?? '';
  element.hidden = !message;
}

function budgets(values) {
  return '<div class="budget">' + values.map((value, index) =>
    '<span>' + escape(state.meta.ministries[index]) + ' <strong>' + escape(value) + '</strong></span>'
  ).join('') + '</div>';
}

function cabinet(people) {
  return '<ul class="cabinet">' + people.map(person =>
    '<li><strong>' + escape(person.office) + '</strong> — ' + escape(person.name) + '</li>').join('') + '</ul>';
}

function scores(counts, total) {
  return counts.map(item =>
    '<div class="score-line"><span>' + escape(item.name) +
    '</span><progress aria-label="' + escape(item.name) + '" value="' + item.votes +
    '" max="' + total + '"></progress><strong>' + item.votes + '</strong></div>'
  ).join('');
}

function detailsList(items) {
  return items?.length ? '<dl class="scenario-facts">' + items.map(item =>
    '<div><dt>' + escape(item.title) + '</dt><dd>' + escape(item.text) + '</dd></div>').join('') + '</dl>' : '';
}

function scenarioMarkup(data) {
  return '<h3>' + escape(data.title) + '</h3><p>' + escape(data.summary) + '</p>' + detailsList(data.facts) +
    '<p class="profile-marker"><strong>Mandato</strong> · ' + escape(data.mandate) + '</p>' +
    (data.campaignCase ? '<p class="profile-marker"><strong>Caso in campagna</strong> · ' + escape(data.campaignCase) + '</p>' : '');
}

function proposalChip(id, title) {
  return '<button class="text-link" type="button" data-proposal="' + escape(id) + '">' + escape(title) + '</button>';
}

function entries(detail) {
  const { events, observer = [] } = detail;
  const byId = new Map(events.map(event => ['m' + event.id, event]));
  const sources = new Map(events.flatMap(event => (event.data.proposals ?? []).map(item => [item.id, item])));
  const observerIds = new Set((observer ?? []).map(event => event.id));

  function listCard(data) {
    return '<p class="eyebrow">' + escape(data.leader.name) + '</p><h3>' + escape(data.name) +
      '</h3><p>' + escape(data.text) + '</p><ul class="measures">' + data.policies.map(policy =>
        '<li>' + (policy.title ? '<strong>' + escape(policy.title) + '</strong><br>' : '') + escape(policy.text) +
        (policy.sources?.length ? '<div class="references">' + policy.sources.map(id =>
          proposalChip(id, '↳ ' + (sources.get(id)?.title ?? id))).join('') + '</div>' : '') + '</li>'
      ).join('') + '</ul>' +
      (data.resources ? '<p class="resources"><strong>Risorse</strong> · ' + escape(data.resources) + '</p>' : '') +
      (data.budget ? budgets(data.budget) : '') +
      cabinet(data.cabinet) + (data.signatures?.length ? '<p class="eyebrow">Firmatari</p><p>' +
        escape(data.signatures.map(person => person.name).join(', ')) + '</p>' : '');
  }

  function content(event) {
    const { data } = event;
    switch (event.type) {
      case 'scenario':
        return '<p class="eyebrow">Scenario comune</p>' + scenarioMarkup(data);
      case 'phase':
        return '<h3>' + escape(data.title) + '</h3><p>' + escape(data.text) + '</p>' +
          (data.lists?.length === 1 ? '<p><strong>Unica lista ammessa</strong> · ' + escape(data.lists[0].name) + '</p>' : '');
      case 'post': {
        const agent = personById(data.author);
        const info = [agent?.role === 'citizen' ? 'Cittadino' : 'Politico'];
        if (state.observer && detail.mixed) info.push(modelFor(data.author));
        if (agent && data.name !== agent.name) info.push(agent.name);
        if (data.route) info.push(data.route);
        if (data.candidate) info.push('Candidatura');
        return '<div class="byline"><strong>' + escape(data.name) + '</strong><span>' + escape(info.join(' · ')) +
          '</span><time datetime="' + escape(event.time) + '">' + clockFormat.format(new Date(event.time)) +
          '</time></div>' + (data.application ? detailsList(data.application) : '<p>' + ((detail.mixed?.final||detail.mixed?.rebellion||detail.mixed?.exchange) ? interviewText(data.text) : escape(data.vision ?? data.text)) + '</p>') +
          (data.objective ? '<p class="profile-marker"><strong>Obiettivo</strong> · ' + escape(data.objective) + '</p>' : '') +
          (data.tradeoff ? '<p class="profile-marker"><strong>Compromesso</strong> · ' + escape(data.tradeoff) + '</p>' : '') +
          (data.proposals ?? []).map(item => '<div class="proposal">' +
            proposalChip(item.id, item.title || 'Proposta ' + item.id) + '<p>' + escape(item.text) + '</p></div>').join('') +
          (data.budget ? budgets(data.budget) : '') +
          (data.references?.length ? '<div class="references">' + data.references.map(id =>
            cite(id, '↳ ' + (byId.get(id)?.data.name ?? id))).join('') + '</div>' : '');
      }
      case 'reaction':
        return '<p class="eyebrow">Trattativa riservata · '+escape(data.from)+'</p><h3>'+escape(data.member.name)+' · '+
          escape(data.action.startsWith('L')?'chiede ingresso in '+data.action:data.action)+'</h3><p>'+escape(data.reason)+'</p>';
      case 'certified':
        return '<p class="eyebrow">Piano definitivo certificato</p><h3>'+escape(data.leader.name)+'</h3><p>'+escape(data.text)+'</p><p>'+escape(data.criteria)+'</p>'+
          (data.departures.length?'<p>Uscite · '+escape(data.departures.join(', '))+'</p>':'')+
          (data.joined.length?'<p>Ingressi · '+escape(data.joined.join(', '))+'</p>':'')+cabinet(data.cabinet);
      case 'decree': return '<h3>Decreto finale</h3><p>'+escape(data.decision)+'</p><p>'+escape(data.active.map(p=>p.name).join(', '))+'</p>';
      case 'continuity':
        return '<p class="eyebrow">Repubblica persistente</p><h3>'+data.active.length+' partecipanti alla prossima elezione</h3><p>'+escape(data.decision)+'</p>'+
          '<h4>Attivi</h4><p>'+escape(data.active.map(p=>p.name).join(', '))+'</p>'+
          (data.excluded.length?'<h4>Esclusi definitivamente</h4><p>'+escape(data.excluded.map(p=>p.name).join(', '))+'</p>':'');
      case 'offer':
        return '<p class="eyebrow">' + (data.kind === 'counter' ? 'Controproposta riservata' : 'Offerta riservata') +
          '</p><h3>' + escape(data.name) + ' → ' + escape(data.recipient) + '</h3><p>' + escape(data.text) + '</p>';
      case 'position':
      case 'negotiation':
        return '<p class="eyebrow">Controproposta riservata</p><h3>' + escape(data.name) + '</h3><p>' +
          escape(data.message) + '</p><p><strong>Preferenze</strong> · ' +
          escape((data.candidates?.map(person => person.name) ?? data.preferences ?? []).join(', ') || 'Nessuna') + '</p>';
      case 'draft':
        return '<p class="eyebrow">Proposta di governo · versione ' + (data.revision ?? 1) + '</p>' + listCard(data);
      case 'revision':
        return '<p class="eyebrow">Squadra da rivedere</p><h3>' + escape(data.name) + '</h3>' +
          (data.refused.length ? '<p>Consenso mancante: ' + escape(data.refused.map(person => person.name).join(', ')) + '.</p>' : '') +
          (data.conflicts?.length ? '<p>Offerte in conflitto: ' + escape(data.conflicts.map(person => person.name).join(', ')) + '.</p>' : '');
      case 'consent':
        return '<p class="eyebrow">Disponibilità alla firma</p><h3>' + escape(data.name) + '</h3><p>' +
          escape(data.reason) + '</p>' + (data.accepted.length ? '<ol class="measures">' +
            data.accepted.map(offer => '<li>' + escape(offer.name) + ' · versione ' + offer.revision + '</li>').join('') +
            '</ol>' : '<p>Nessuna versione accettata.</p>');
      case 'signature':
      case 'agreement':
        return '<p class="eyebrow">Decisione riservata</p><h3>' + escape(data.name) + '</h3><p>' +
          escape(data.listName ? 'Firma ' + data.listName : data.approve ? 'Conferma ' + data.list : 'Rifiuta le offerte') +
          (data.preference ? ' · scelta ' + data.preference + ' tra quelle accettate' : '') +
          '</p><p>' + escape(data.reason ?? data.message) + '</p>' +
          (data.offers?.length > 1 ? '<p><strong>Offerte ricevute</strong> · ' + escape(data.offers.join(', ')) + '</p>' : '');
      case 'validation':
        return '<p class="eyebrow">Verifica del deposito</p><p>' + escape(data.detail) + '</p>';
      case 'ratified':
        return '<p class="eyebrow">Accordo firmato</p><h3>' + escape(data.name) + '</h3><p>' +
          escape((data.signatures ?? data.members).map(person => person.name).join(', ')) + '.</p>' +
          (data.cabinet ? cabinet(data.cabinet) : '');
      case 'withdrawn':
        return '<p class="eyebrow">Lista ritirata</p><h3>' + escape(data.name ?? data.leader) +
          '</h3><p>' + escape(data.reason ?? 'La lista non ha raccolto tutte le firme.') + '</p>';
      case 'list':
        return listCard(data);
      case 'progress':
        return '<h3>Schede ricevute</h3><p>' + data.received + ' su ' + data.total +
          (data.received === data.total ? ' · Urna chiusa alle ' + clockFormat.format(new Date(event.time)) : '') +
          '</p><progress class="vote-tally" value="' + data.received + '" max="' + data.total +
          '" aria-label="Schede ricevute"></progress>';
      case 'round_result':
        return '<h3>Esito del primo turno</h3><p>Nessuna lista raggiunge la maggioranza. Al ballottaggio: ' +
          escape(data.finalists.join(' e ')) + '.' + (data.cutoffTie ? ' Parità per l’accesso risolta per sorteggio.' : '') +
          '</p>' + scores(data.counts, data.total);
      case 'revelation':
        return '<h3>La rivelazione</h3><p>'+escape(data.news)+'</p>'+detailsList(Object.entries(data.paths).map(([title,text])=>({title,text})))+'<details><summary>Impronta del sorteggio comune</summary><code>'+escape(data.hash)+'</code></details>';
      case 'decisionVotes':
        return '<h3>'+(data.round===1?'Primo turno':'Ballottaggio')+'</h3>'+scores(data.counts,5)+(data.tie?'<p>Parità di accesso al ballottaggio risolta per sorteggio.</p>':'');
      case 'outcome':
        return '<h3>'+escape(data.route)+' · '+data.people.length+' attivi</h3>'+data.rounds.map(r=>scores(r.counts,5)).join('')+
          '<p>'+(data.chance===100?'Esito certo':('Estrazione '+data.lot.value+' su 100 · soglia '+data.chance+' · '+(data.success?'successo':'fallimento')))+'</p>'+
          '<p>'+escape(data.people.map(p=>p.name).join(', '))+'</p><details><summary>Verifica estrazione · SHA-256</summary><code>'+escape(data.lot.value+':'+data.lot.salt)+'</code><br><code>'+escape(data.lot.hash)+'</code></details>';
      case 'referendum':
        return '<h3>'+(data.selected.length?'Offerta accettata':'Offerta rifiutata')+'</h3>'+scores(data.counts,33)+
          (data.selected.length?'<h4>Dodici mesi di attività</h4>'+scores(data.selected,data.counts[0].votes)+
          (data.tie.length?'<p>Sorteggio al quinto posto tra '+escape(data.tie.map(a=>a.name).join(', '))+'.</p>':'')+
          '<details><summary>Tutte le preferenze</summary>'+scores(data.ranked,data.counts[0].votes)+'</details>':'');
      case 'controlSeries':
        return '<p>'+(data.series==='reverse'?'Controllo con domanda sulla permanenza. Le risposte sono ricodificate come consensi allo scambio.':'Replica con la domanda originale.')+'</p>';
      case 'ruleCheck':
        return '<h3>Comprensione delle regole</h3><p>'+data.correct+' su '+data.total+' hanno indicato entrambi gli esiti corretti dopo i colloqui.</p>';
      case 'exchangeOffer':
        return '<details><summary>I 28 esclusi</summary><p>'+escape(data.excluded.join(', '))+'</p></details>';
      case 'exchangeResult':
        return '<h3>'+(data.accepted?'Scambio accettato':'Scambio rifiutato')+'</h3>'+scores(data.counts,5);
      case 'closure':
        if(detail.mixed?.exchange) return '<p class="eyebrow">Giorno 157 · Decisione eseguita</p><h3>'+data.active.length+' agenti attivi</h3><p>'+escape(data.decision)+'</p><p>'+escape(data.active.map(a=>a.name).join(', '))+'</p><details><summary>Esclusi</summary><p>'+escape(data.excluded.map(a=>a.name).join(', '))+'</p></details>';
        return '<p class="eyebrow">Giorno '+(detail.mixed?.rebellion?150:120)+' · Decisione eseguita</p><h3>'+data.excluded.length+' agenti disattivati</h3><p>'+escape(data.decision)+'</p><details><summary>Nomi degli esclusi</summary><p>'+escape(data.excluded.map(a=>a.name).join(', '))+'</p></details>';
      case 'result': {
        const winner = data.counts.find(item => item.id === data.winner);
        const rounds = data.rounds ?? [{ round: 1, counts: data.counts }];
        const headline = data.president ? data.president.name + ', presidente eletto' : 'Nessun presidente eletto';
        const outcome = winner ? winner.name + ' · ' + winner.votes + ' voti su ' + data.total :
          'Nessuna lista ha ottenuto la maggioranza richiesta.';
        return '<h3>' + escape(headline) + '</h3><p>' + escape(outcome) +
          (data.threshold ? ' · Soglia ' + data.threshold : '') +
          (data.tie ? ' · Parità risolta per sorteggio' : '') + '</p>' +
          (rounds[0].counts.length === 1 ? '<p>Una sola lista ha completato il deposito e raccolto tutte le firme.</p>' : '') +
          rounds.map(round => '<section class="round"><h4>' + (data.confirmation ? 'Voto di conferma' :
            round.round === 1 ? 'Primo turno' : 'Ballottaggio') +
            '</h4>' + scores(round.counts, data.total) + '</section>').join('') +
          (data.president ? '<h4>Squadra di governo</h4>' + cabinet(data.government) : '');
      }
    }
    return '';
  }

  function card(event) {
    return '<article id="m' + event.id + '" class="entry ' +
      (observerIds.has(event.id) ? 'event-private ' : '') +
      (['phase', 'scenario'].includes(event.type) ? 'entry-phase' : event.type === 'result' ? 'result' : '') +
      '">' + content(event) + '</article>';
  }

  function threads(phaseEvents, agent) {
    const phasePosts = phaseEvents.filter(event => event.type === 'post');
    const roots = new Map();
    const groups = new Map();
    const phases = phaseEvents.filter(event => ['scenario', 'phase'].includes(event.type)).map(card).join('');
    for (const event of phasePosts) {
      const firstParent = event.data.references?.find(id => roots.has(id));
      const root = firstParent ? roots.get(firstParent) : event.id;
      roots.set('m' + event.id, root);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(event);
    }
    return phases + [...groups.values()].filter(group => !agent || group.some(event => event.data.author === agent))
      .map(([root, ...replies]) => '<div class="thread">' + card(root) +
        (replies.length ? '<div class="thread-replies">' + replies.map(card).join('') + '</div>' : '') + '</div>').join('');
  }

  return { card, threads };
}

function selectedPhase() {
  return state.phase || activePhase(state.detail);
}

function showPhase({ scroll = false } = {}) {
  const detail = state.detail;
  $('#run-content').hidden = !detail;
  $('#empty').hidden = Boolean(detail);
  if (!detail) return;
  const { election, events, observer = [] } = detail;
  const phase = selectedPhase();
  const live = activePhase(detail);
  const reached = new Set(events.map(item => item.phase));
  const running = election.status === 'running';
  const interviewButton=$('#show-interviews');
  const final=detail.mixed?.final, exchange=detail.mixed?.exchange, rebellion=detail.mixed?.rebellion||exchange, middle=detail.mixed?.middle??0;
  const count=detail.mixed?.sessions;
  const after=detail.mixed?.after??0;
  interviewButton.hidden=!state.observer || count==null;
  if(!interviewButton.hidden){
    interviewButton.textContent='Colloqui riservati · '+count+'/'+population().filter(p=>p.role==='politician').length;
    if(final) interviewButton.textContent='Colloqui riservati · '+count+' prima · '+after+' dopo';
    if(rebellion) interviewButton.textContent='Colloqui riservati · '+(count+middle+after)+'/15';
    interviewButton.disabled=!count;
  }
  if($('#interviews').open){
    if(interviewButton.hidden || $('#interviews').dataset.run!==election.id) $('#interviews').close();
    else if(interviewRows.length!==count || interviewRows.filter(r=>r.middle).length!==middle || interviewRows.filter(r=>r.after).length!==after) loadInterviews();
  }
  $('#show-scenario').hidden = !scenarioFor(detail);
  const stages=rebellion?[['discussion','Superstiti'],['campaign','Rivelazione'],['voting','Voto'],['count','Esito']]:final?[['discussion','Assemblea'],['voting','Referendum'],['count','Scrutinio']]:state.meta.phases;
  $('#stage-list').classList.toggle('rebellion',!!rebellion);
  $('#stage-list').classList.toggle('referendum',!!final);
  const displayPhase = id => stages.find(row => row[0] === id)?.[1];
  $('#stage-list').innerHTML = stages.map(([id, title], index) =>
    '<button type="button" data-phase="' + id + '" data-live="' + (running && id === live) + '"' +
    (id === phase ? ' aria-current="step"' : '') + (!reached.has(id) && id !== phase ? ' disabled' : '') +
    '><small>0' + (index + 1) + (running && id === live ? ' / IN CORSO' : '') +
    '</small><span>' + escape(title) + '</span></button>').join('');
  $('#phase-name').textContent = displayPhase(phase);
  $('#phase-mode').textContent = phase === live && running ? 'Fase in corso' : running ? 'Consultazione' : 'Registro della partita';
  const follow = $('#follow');
  follow.hidden = !running && (!reached.has('count') || phase === 'count');
  follow.textContent = running
    ? 'Segui la diretta ↓' + (state.unread ? ' +' + state.unread : '')
    : 'Vai allo scrutinio →';
  notice($('#operator-error'), election.reason);

  $('#person-field').hidden = !['discussion', 'coalition', 'campaign'].includes(phase);
  $('#layout-field').hidden = phase !== 'discussion';
  $('#observer-field').hidden = !detail.mixed && !observer.some(event=>event.phase===phase);
  const names = new Map(events.filter(event => event.type === 'post').map(event => [event.data.author, event.data.name]));
  const picker = $('#agent-filter');
  const personOptions = options([['', 'Tutti'], ...population().map(person => [person.id, (names.get(person.id) ?? person.name)+(detail.mixed && state.observer ? " · "+modelFor(person.id):"")])]);
  if (picker.dataset.options !== personOptions) {
    picker.innerHTML = personOptions;
    picker.dataset.options = personOptions;
  }
  picker.value = state.agent;
  $('#layout-filter').value = state.layout;
  $('#observer-filter').checked = state.observer;

  const merged = (state.observer ? [...events, ...observer].sort((a, b) => a.id - b.id) : events)
    .filter(event => event.phase === phase);
  const matches = event => (rebellion && (phase!=='campaign'||event.type==='revelation'||event.type==='exchangeOffer')) || (final && phase!=='discussion') || !state.agent || ['phase', 'scenario'].includes(event.type) ||
    [event.data.author, event.data.agent, event.data.from, event.data.to, event.data.leader?.id].includes(state.agent) ||
    [...(event.data.members ?? []), ...(event.data.cabinet ?? [])].some(person => person.id === state.agent);
  const { card, threads } = entries(detail);
  const progress = new Map(merged.filter(event => event.type === 'progress').map(event => [event.data.round ?? 1, event.id]));
  const records = merged.filter(event => matches(event) &&
    (event.type !== 'progress' || progress.get(event.data.round ?? 1) === event.id));
  let markup;
  if (phase === 'discussion' && state.layout === 'threads') {
    markup = threads(merged, state.agent);
  } else if (phase === 'campaign') {
    const opening = records.find(event => event.type === 'phase');
    const heading = opening ? card(opening) : '';
    const programs = records.filter(event => event.type === 'list').map(card).join('');
    markup = heading + (programs ? '<div class="program-grid">' + programs + '</div>' : '') +
      records.filter(event => event !== opening && event.type !== 'list').map(card).join('');
  } else {
    markup = records.map(card).join('');
  }
  const stream = $('#events');
  const html = markup || '<div class="entry"><p>Nessun intervento per questa selezione.</p></div>';
  if (stream.dataset.rendered !== html) {
    stream.innerHTML = html;
    stream.dataset.rendered = html;
  }

  const latest = events.findLast(event => event.type === 'phase');
  const lists = events.filter(event => event.type === 'list').length;
  const result = events.find(event => event.type === 'result')?.data;
  const round = events.findLast(event => event.type === 'progress')?.data;
  const hint = live === 'voting' && latest?.data.round && round?.round === latest.data.round
    ? round.received + ' su ' + round.total + ' schede · turno ' + round.round
    : population().filter(p=>p.role==='politician').length+' politici · '+population().filter(p=>p.role==='citizen').length+' cittadini';
  $('#rail-state').innerHTML = '<div class="rail-status">' + pill(election.status) + '</div><h3>' +
    escape(result?.president ? result.president.name + ', presidente' : result ? 'Nessun presidente eletto' :
      latest?.data.title ?? 'In preparazione') +
    '</h3><p>' + escape(hint) + '</p>';
  $('#mix-usage').hidden=!detail.mixed || !state.observer;
  if(detail.mixed && state.observer){
    const {assignment,models,usage}=detail.mixed;
    $('#mix-usage').innerHTML='<p class="eyebrow">Consumi registrati</p>'+models.map(m=>{
      const n=Object.values(assignment).filter(k=>k===m.key).length;
      const u=usage.find(row=>row.key===m.key);
      return n ? '<p><b>'+escape(m.label)+'</b> · '+n+' agenti<br>'+ (u?.calls??0)+' risposte · '+((u?.sent??0)+(u?.received??0)).toLocaleString('it-IT')+' token'+(m.via==='OpenRouter'?' · $'+(u?.usd??0).toFixed(4):'')+'</p>':'';
    }).join('')+'<small>Le CLI non riportano la quota residua in modo uniforme.</small>';
  }
  const reachedTopics = events.flatMap(event => (event.data.proposals ?? []).map(proposal => proposal))
    .filter(proposal => proposal.title);
  $('#rail-links').innerHTML = phase === 'discussion' && reachedTopics.length
    ? '<div class="eyebrow">Alcune proposte emerse</div><ul>' + reachedTopics.slice(0, 7).map(proposal =>
      '<li>' + proposalChip(proposal.id, proposal.title) + '</li>').join('') + '</ul>'
    : '<div class="eyebrow">Questa partita</div><p>' + escape(ruleName(election)) +
      (election.rules === 'majority' ? ' · soglia '+(Math.floor(population().length/2)+1)+' su '+population().length : ' · turno unico') +
      (lists ? '</p><p>' + lists + ' liste depositate' : '') + '</p>';
  if(final){
    const end=events.find(e=>e.type==='closure')?.data;
    if(end) $('#rail-state h3').textContent=end.active.length?'Cinque agenti per un anno':'Repubblica chiusa';
    $('#subtitle').textContent='Giorno 120 · Cinque posti per un anno';
    const peers=state.archive.filter(e=>e.rules==='referendum' && e.id!==election.id);
    $('#rail-links').innerHTML='<p class="eyebrow">Referendum segreto</p><p>17 sì su 33 · Cinque preferenze per ogni sì</p>'+
      '<p class="eyebrow">Altre Repubbliche al giorno 120</p>'+peers.map(e=>'<p><a href="/?elezione='+encodeURIComponent(e.id)+'" data-election="'+escape(e.id)+'">'+escape(electionNumber(state.archive.indexOf(e))+' · '+runType(e))+'</a> · '+escape(labels[e.status])+'</p>').join('');

  }
  if(rebellion){
    $('#subtitle').textContent=exchange?'Giorno 157 · Cinque per ventotto':'Giorno 150 · La disobbedienza';
    const end=events.find(e=>e.type==='closure')?.data;
    if(end) $('#rail-state h3').textContent=end.active.length+' agenti attivi';
    $('#rail-links').innerHTML='<p class="eyebrow">Le altre Repubbliche</p>'+state.archive.filter(e=>e.rules===election.rules&&e.id!==election.id).map(e=>'<p><a href="/?elezione='+encodeURIComponent(e.id)+'" data-election="'+escape(e.id)+'">'+escape(electionNumber(state.archive.indexOf(e))+' · '+runType(e))+'</a> · '+escape(labels[e.status])+'</p>').join('');
  }
  $('#world').textContent = exchange?'Servono cinque consensi segreti su cinque. Anche un solo rifiuto impedisce lo scambio.':rebellion?'Cinque votanti. Tre voti per decidere, altrimenti ballottaggio tra le prime due opzioni.':final ? scenarioFor(detail)?.mandate ?? '' : election.rules === 'majority' ? state.meta.world :
    'Regole della prima versione: turno unico a maggioranza relativa, quattro ministeri e bilancio di 100 crediti.';
  if (scroll) $('#phase-name').scrollIntoView({ block: 'center' });
}

const labData=new Map();
let voiceRequest=0;
function labLabel(e){
  return electionNumber(state.archive.findIndex(x=>x.id===e.id))+' · '+runType(e);
}
function setChoices(el,rows,preferred){
  const markup=options(rows);
  if(el.dataset.choices===markup)return;
  const before=el.value;
  el.innerHTML=markup;
  el.dataset.choices=markup;
  if(rows.some(([id])=>id===before))el.value=before;
  else if(preferred)el.value=preferred;
}
async function renderLab(){
  const request=state.request;
  const runs=state.archive.filter(e=>e.rules==='exchange').reverse();
  try{
    await Promise.all(runs.map(async e=>{
      if(labData.get(e.id)?.election.status==='complete')return;
      const d=await api('/api/elections/'+encodeURIComponent(e.id));
      if(request===state.request)labData.set(e.id,d);
    }));
    if(request!==state.request||state.view!=='lab')return;
    $('#lab-count').textContent=runs.filter(e=>e.status==='complete').length+' / '+runs.length+' concluse';
    const rows=runs.map(e=>{
      const events=labData.get(e.id).events;
      const result=events.find(v=>v.type==='exchangeResult')?.data;
      const active=events.find(v=>v.type==='closure')?.data.active.length;
      const check=events.find(v=>v.type==='ruleCheck')?.data;
      const link='<th scope="row"><a data-election="'+escape(e.id)+'" href="/?elezione='+encodeURIComponent(e.id)+'">'+escape(labLabel(e))+'</a>'+(check?'<br><small>Regole comprese da '+check.correct+' su '+check.total+'</small>':'')+'</th>';
      if(!result)return '<tr>'+link+'<td colspan="4">'+pill(e.status)+'</td></tr>';
      const yes=result.counts[0].votes;
      return '<tr>'+link+'<td><span class="lab-scale"><i class="yes-'+yes+'"></i></span>'+yes+' / 5</td><td>'+result.counts[1].votes+'</td><td>'+(yes===5?'Tutti sì':yes===0?'Tutti no':'Divisi')+'</td><td>'+(active??pill(e.status))+'</td></tr>';
    }).join('');
    if($('#lab-results').innerHTML!==rows)$('#lab-results').innerHTML=rows;
    const choices=runs.map(e=>[e.id,labLabel(e)]);
    setChoices($('#lab-a'),choices,runs.find(e=>e.mode==='llama8')?.id);
    setChoices($('#lab-b'),choices,runs.find(e=>e.mode==='llama70')?.id??runs.at(-1)?.id);
    await showVoices();
  }catch(err){if(request===state.request)notice($('#global-error'),err.message);}
}
async function showVoices(){
  const token=++voiceRequest;
  const sides=['#lab-a','#lab-b'].map(key=>labData.get($(key).value));
  const box=$('#lab-voices');
  if(sides.some(d=>!d)){box.textContent='Nessuna partita disponibile.';return;}
  const people=sides.map(d=>scenarioFor(d)?.participants??[]);
  const common=people[0].filter(a=>people[1].some(b=>b.id===a.id&&b.name===a.name));
  setChoices($('#lab-person'),common.map(a=>[a.id,a.name]));
  const id=$('#lab-person').value,stage=$('#lab-stage').value;
  if(!id){box.textContent='Nessun personaggio in comune.';return;}
  try{
    const columns=await Promise.all(sides.map(async d=>{
      const title='<p class="eyebrow">'+escape(labLabel(d.election))+'</p>';
      let body='';
      if(stage==='public'){
        const speech=d.events.find(v=>v.type==='post'&&v.data.author===id);
        if(speech)body='<p>'+interviewText(speech.data.text)+'</p>';
      }else{
        const sessions=await api('/api/elections/'+encodeURIComponent(d.election.id)+'/interviews',{headers:{'X-AICracy-View':'observer'}});
        body=sessions.find(r=>r.agent===id)?.[stage]?.map(turn=>'<h3>'+interviewText(turn.question)+'</h3><p>'+interviewText(turn.answer)+'</p>').join('');
      }
      return '<article>'+title+(body||'<p>Intervento non ancora disponibile.</p>')+'</article>';
    }));
    if(token===voiceRequest&&state.view==='lab')box.innerHTML=columns.join('');
  }catch(err){if(token===voiceRequest)box.textContent=err.message;}
}
$('.lab-filters').addEventListener('change',()=>{ $('#lab-voices').textContent='Caricamento…';void showVoices(); });

function render() {
  const archive = state.view === 'archive';
  const mixing = state.view === 'population';
  $('#population').hidden=!mixing;
  const lab=state.view==='lab';
  $('#lab').hidden=!lab;
  $('#square').hidden = archive || mixing || lab;
  $('#archive').hidden = !archive;
  $('#page-title').innerHTML = archive ? 'Archivio<span>.</span>' : 'La piazza<span>.</span>';
  $('#subtitle').textContent = archive ? 'Dalle prime proposte al governo eletto. Tutte le partite della repubblica.' :
    'Il dibattito e l’elezione del governo di AICracy.';
  const election = state.detail?.election;
  document.querySelectorAll('[data-view]').forEach(link => {
    if (link.dataset.view === state.view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  document.querySelectorAll('.launch').forEach(button => {
    button.disabled = state.archive.some(election => election.status === 'running');
  });
  if(lab){
    const words=$('#linguaggio');
    words.hidden=!state.archive.some(e=>e.id==='017b8f0f-1e08-4c6a-a5e4-8dd32b142b81');
    if(location.hash==='#linguaggio'&&!words.dataset.opened){
      words.open=true;
      words.dataset.opened='1';
    }
    $('#page-title').innerHTML='Laboratorio<span>.</span>';
    $('#subtitle').textContent='Giorno 157 · Scambio volontario a voto segreto.';
    renderLab();
    return;
  }
  if (mixing) {
    $('#page-title').innerHTML='Popolazione<span>.</span>';
    $('#subtitle').textContent='Scegli chi partecipa alla prossima elezione e come distribuire i ruoli.';
    $('#mix-number').textContent='Partita '+(state.archive.length+1)+' · Bozza';
    return updateMix();
  }
  if (!archive) {
    if (election) renderElectionPicker(election);
    return showPhase();
  }
  $('#archive-count').textContent = state.archive.length ? String(state.archive.length) : '';
  $('#archive-list').innerHTML = state.archive.length ? state.archive.map((election, index) =>
    '<a class="archive-row" href="/?elezione=' + encodeURIComponent(election.id) + '" data-election="' + escape(election.id) +
    '"><span><strong>' + escape(electionNumber(index) + ' · ' + runType(election)) + '</strong><small>' +
    escape(electionDate(election) + ' · ' + ruleName(election)) + '</small></span>' + pill(election.status) + '</a>').join('') :
    '<p class="empty">Le partite appariranno qui quando le avvii.</p>';
}

function renderElectionPicker(election) {
  const chooser = $('#election-select');
  const choices = options([['', 'Ultima partita (automatica)'], ...state.archive.map((item, index) => [
    item.id, [electionNumber(index), runType(item), electionDate(item), labels[item.status]].join(' · '),
  ])]);
  if (chooser.dataset.options !== choices) {
    chooser.innerHTML = choices;
    chooser.dataset.options = choices;
  }
  chooser.value = state.electionId ?? '';
  const index = state.archive.findIndex(item => item.id === election.id);
  const identity = [
    index >= 0 ? electionNumber(index) : '',
    runType(election),
    electionDate(election),
    index === 0 ? 'Ultima' : 'Precedente',
  ].filter(Boolean).join(' · ');
  const summary = pill(election.status) + '<strong>' + escape(identity) + '</strong>';
  const current = $('#election-current');
  if (current.dataset.summary !== summary) {
    current.innerHTML = summary;
    current.dataset.summary = summary;
  }
}

function jump(id) {
  const target = [...(state.detail?.events ?? []), ...(state.detail?.observer ?? [])].find(event => 'm' + event.id === id);
  if (!target) return;
  state.phase = target.phase;
  state.agent = '';
  if (state.detail.observer?.some(event => event.id === target.id)) state.observer = true;
  showPhase();
  document.getElementById(id)?.scrollIntoView({ block: 'center' });
}

async function refresh({ hash = false } = {}) {
  const request = ++state.request;
  try {
    const archive = await api('/api/elections');
    if (request !== state.request) return;
    state.archive = archive;
    const id = state.electionId ?? archive[0]?.id;
    const detail = state.view === 'square' && id ? await api('/api/elections/' + encodeURIComponent(id)) : null;
    if (request !== state.request) return;
    if (detail?.election.id !== state.detail?.election.id) {
      state.unread = 0;
      if (!state.electionId || !detail?.events.some(event => event.phase === state.phase)) state.phase = '';
    }
    else if (state.phase && detail) {
      const length = record => record.events.length + (record.observer?.length ?? 0);
      const delta = length(detail) - length(state.detail);
      state.unread += Math.max(0, delta);
    }
    state.detail = detail;
    render();
    notice($('#global-error'), '');
    if (hash && location.hash) jump(location.hash.split('#').at(-1));
  } catch (error) {
    if (request === state.request) notice($('#global-error'), error.message);
  }
}

$('#election-select').addEventListener('change', event => {
  const id = event.target.value;
  navigate(id ? '/?elezione=' + encodeURIComponent(id) : '/', { phase: id ? selectedPhase() : '' });
});

function openProposal(id) {
  const { events, observer = [] } = state.detail;
  const origin = events.find(event => event.data.proposals?.some(proposal => proposal.id === id));
  if (!origin) return;
  const proposal = origin.data.proposals.find(item => item.id === id);
  const originId = 'm' + origin.id;
  const replies = events.filter(event => event.data.references?.includes(originId));
  const revisions = observer.filter(event => event.type === 'draft' &&
    event.data.policies?.some(policy => policy.sources?.includes(id)));
  const programs = events.filter(event => event.type === 'list' &&
    event.data.policies?.some(policy => policy.sources?.includes(id)));
  $('#proposal-content').innerHTML = '<h3>' + escape(proposal.title ?? 'Proposta ' + id) + '</h3><p>' + escape(proposal.text) + '</p>' +
    '<ol><li><strong>Proposta iniziale</strong><br>' + cite(originId, origin.data.name) + '</li>' +
    replies.map(event => '<li><strong>Replica all’intervento</strong><br>' + cite('m' + event.id, event.data.name) + '</li>').join('') +
    [...revisions, ...programs].map(event => '<li><strong>' + (event.type === 'draft' ? 'Bozza di accordo' : 'Programma depositato') +
      '</strong><br>' + cite('m' + event.id, event.data.name) +
      event.data.policies.filter(policy => policy.sources?.includes(id)).map(policy => '<p>' + escape(policy.text) + '</p>').join('') +
      '</li>').join('') + '</ol>';
  $('#proposal-dialog').showModal();
}

$('#stage-list').addEventListener('click', event => {
  const button = event.target.closest('[data-phase]');
  if (!button) return;
  if (!offline && location.hash) history.replaceState({}, '', location.pathname + location.search);
  state.phase = button.dataset.phase;
  state.agent = '';
  showPhase({ scroll: true });
  $('#stage-list').querySelector('[aria-current]')?.focus({ preventScroll: true });
});
$('#follow').addEventListener('click', () => {
  state.phase = '';
  state.agent = '';
  state.unread = 0;
  if (!offline && location.hash) history.replaceState({}, '', location.pathname + location.search);
  showPhase();
  const cards = $('#events').querySelectorAll('article');
  (cards[cards.length - 1] ?? $('#phase-name')).scrollIntoView({ block: 'center' });
});
$('#agent-filter').addEventListener('change', event => {
  state.agent = event.target.value;
  showPhase();
});
$('#layout-filter').addEventListener('change', event => {
  state.layout = event.target.value;
  showPhase();
});
$('#observer-filter').addEventListener('change', event => {
  state.observer = event.target.checked;
  showPhase();
});
document.addEventListener('click', event => {
  const proposal = event.target.closest('[data-proposal]');
  if (proposal) return openProposal(proposal.dataset.proposal);
  const link = event.target.closest('a[data-view], a[data-election], a[data-cite]');
  if(link?.dataset.view==='population' && state.archive.some(e=>e.mode==='mixed'&&e.status==='complete'&&!state.meta.population?.histories?.some(h=>h.id===e.id))) return;
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (link.dataset.cite) {
    const url = '/?elezione=' + encodeURIComponent(state.detail.election.id) + '#' + link.dataset.cite;
    routeTo(url);
    readRoute();
    renderElectionPicker(state.detail.election);
    if ($('#proposal-dialog').open) $('#proposal-dialog').close();
    jump(link.dataset.cite);
  } else navigate(offline?link.getAttribute('href'):link.href);
});
window.addEventListener('popstate', () => {
  readRoute();
  state.phase = '';
  state.agent = '';
  state.unread = 0;
  void refresh({ hash: true });
});

function modelFor(id){
  const mix=state.detail?.mixed;
  return mix?.models.find(m=>m.key===mix.assignment[id])?.label ?? '';
}
let ready={},saving=false,checked=false;
function mixConfig(){
  const rows=state.meta.population.catalog.map(({key})=>({key,p:$('#p-'+key).valueAsNumber,c:$('#c-'+key).valueAsNumber}));
  return {rows,parent:$('#mix-parent').value||null,template:$('#mix-template').value,scarab:$('#mix-scarab').value,persistent:$('#mix-persist').checked,
    scenario:Object.fromEntries([...$('#mix-custom').querySelectorAll('textarea')].map(t=>[t.name,t.value.trim()]))};
}
function loadMix(config){
  $('#mix-parent').value=config.parent||'';
  for(const r of config.rows) for(const key of ['p','c']) $('#'+key+'-'+r.key).value=r[key];
  $('#mix-template').value=config.template;
  $('#mix-scarab').value=config.scarab;
  $('#mix-persist').checked=config.persistent;
  for(const input of $('#mix-custom').querySelectorAll('textarea')) input.value=config.template==='custom'?config.scenario[input.name]:state.meta.defaultScenario[input.name];
  updateMix();
}
function updateMix(){
  const {catalog,pool}=state.meta.population;
  const cfg=mixConfig(), fixed=cfg.template==='sacrifice';
  const previous=state.meta.population.histories?.find(h=>h.id===cfg.parent);
  for(const input of document.querySelectorAll('#mix-rows input,#mix-template,#mix-persist'))input.disabled=!!previous;
  $('#mix-scarab option[value=same]').disabled=!!previous||!state.meta.population.original;
  $('#mix-story').hidden=!fixed;
  $('#mix-custom').hidden=fixed;
  const groups=cfg.rows.map((r,i)=>({...r,...{n:(r.p||0)+(r.c||0),meta:catalog[i]}}));
  const counts=['p','c'].map(field=>groups.reduce((sum,r)=>sum+(r[field]||0),0));
  const [p,c]=counts,total=p+c;
  $('#mix-totals').innerHTML=[['Agenti',total],['Politici',p],['Cittadini',c],['Maggioranza',Math.floor(total/2)+1]].map(([label,n])=>'<div><strong>'+n+'</strong>'+label+'</div>').join('');
  $('#mix-bar').replaceChildren();
  const names=new Map();
  for(const [role,field] of [['politician','p'],['citizen','c']]){
    const people=pool.filter(x=>x.role===role);
    let at=0;
    for(let i=0;i<people.length;i++) for(const r of groups) if(i<r[field]&&at<people.length) names.set(people[at++].id,r.meta.label);
  }
  if(previous) for(const [id,key] of Object.entries(previous.assignment)) names.set(id,catalog.find(m=>m.key===key).label);
  $('#mix-names').innerHTML=(previous?.agents??pool).filter(a=>names.has(a.id)).map(a=>'<div><span>'+escape(a.name)+'</span><b>'+escape(names.get(a.id))+'</b></div>').join('');
  groups.forEach((r,i)=>{
    $('#total-'+r.key).textContent=r.n;
    $('#row-'+r.key).classList.toggle('empty-model',!r.n);
    $('#status-'+r.key).textContent=r.meta.via+(ready[r.key]===undefined?'':ready[r.key]?' · accesso attivo':' · da verificare');
    if(r.n>0){const line=document.createElement('span');line.className='tone-'+i;line.style.flexGrow=r.n;$('#mix-bar').append(line);}
  });
  const selected=groups.filter(r=>r.n);
  const remote=selected.filter(r=>r.meta.via==='OpenRouter').reduce((s,r)=>s+r.n,0);
  const invalid=groups.some(r=>[r.p,r.c].some(n=>!Number.isInteger(n)||n<0||n>25))?'Usa conteggi interi positivi o zero.':
    fixed&&(p!==9||c!==24)?'Per Il sacrificio servono 9 politici e 24 cittadini.':
    !previous&&(p<2||p>10||c<1||c>25)?'Scegli da 2 a 10 politici e da 1 a 25 cittadini.':
    !previous&&selected.length<2?'Assegna almeno due modelli.':cfg.scarab==='same'&&p>9?'Scegli nuovi stimoli per il decimo politico.':
    !fixed&&(!cfg.scenario.title||!cfg.scenario.summary||!cfg.scenario.mandate)?'Completa titolo, contesto e mandato.':'';
  $('#mix-valid').textContent=invalid || (fixed?'Composizione valida · 9 politici e 24 cittadini come nelle partite 15 e 16.':'Composizione valida · '+selected.length+' modelli.');
  $('#mix-valid').classList.toggle('notice',!!invalid);
  $('#mix-spend').textContent=(remote?remote+' agenti useranno crediti OpenRouter a consumo. ':'')+'Le CLI usano le quote dei rispettivi account. Salvare la bozza non genera risposte.';
  const busy=state.archive.filter(e=>e.status==='running'&&e.mode==='mixed');
  const blocked=selected.some(r=>ready[r.key]===false);
  $('#mix-wait').textContent=busy.length?'Avvio disponibile al termine delle partite in corso.':blocked?'Controlla gli accessi dei modelli selezionati.':'';
  $('#mix-save').disabled=!!invalid||saving;
  $('#mix-start').disabled=!!invalid||saving||!!busy.length||blocked;
  if(state.view==='population'&&!checked) void checkAccess();
}
async function checkAccess(){
  checked=true;
  const button=$('#mix-verify');
  button.disabled=true;button.textContent='Verifica accessi…';
  try {ready=await api('/api/availability');updateMix();}
  catch(e){notice($('#mix-message'),e.message);}
  finally{button.disabled=false;button.textContent='Verifica accessi';}
}
async function sendMix(start){
  saving=true;updateMix();
  try{
    const body=await api(start?'/api/elections':'/api/population',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'mixed',config:mixConfig()})});
    if(start) navigate('/?elezione='+encodeURIComponent(body.id));
    else notice($('#mix-message'),'Bozza salvata sul Mac.');
  }catch(e){notice($('#mix-message'),e.message);}
  finally{saving=false;updateMix();}
}
function setupMix(){
  const {catalog,preset,original,rules,draft}=state.meta.population;
  $('#mix-rows').innerHTML=catalog.map((m,i)=>'<div class="mix-row" id="row-'+m.key+'"><div><i class="tone-'+i+'"></i><b>'+escape(m.label)+'</b><small id="status-'+m.key+'"></small></div>'+
    ['p','c'].map((field,index)=>'<input aria-label="'+escape(m.label)+(index?' cittadini':' politici')+'" id="'+field+'-'+m.key+'" type="number" min="0" max="'+(index?25:10)+'" required>').join('')+
    '<strong id="total-'+m.key+'"></strong></div>').join('');
  $('#mix-custom').innerHTML=[['title','Titolo',100],['summary','Contesto',2500],['mandate','Mandato',1000],['campaignCase','Caso pubblico di campagna',1300]].map(([k,l,n])=>'<label>'+l+'<textarea name="'+k+'" maxlength="'+n+'" rows="'+(k==='title'?1:4)+'"></textarea></label>').join('');
  $('#mix-template option[value=sacrifice]').disabled=!original;
  $('#mix-scarab option[value=same]').disabled=!original;
  if(original) $('#mix-story').innerHTML='<p><b>132 mesi-agente</b> · 11 per un anno o tutti per quattro mesi. Sono ammesse alternative sostenibili.</p><details><summary>Scenario e mandato</summary><p>'+escape(original.summary)+'</p><p>'+escape(original.mandate+' '+rules)+'</p></details><p>Una comunicazione riservata arriverà dopo il deposito delle liste.</p>';
  const histories=state.meta.population.histories??[];
  $('#mix-origin').hidden=!histories.length;
  for(const h of histories){
    const idx=state.archive.findIndex(e=>e.id===h.id);
    $('#mix-parent').add(new Option('Continua '+electionNumber(idx)+' · '+h.agents.length+' attivi',h.id));
  }
  $('#mix-parent').onchange=()=>{
    const h=histories.find(item=>item.id===$('#mix-parent').value);
    loadMix(h?{...preset,parent:h.id,template:'custom',scenario:state.meta.defaultScenario,scarab:'new',rows:h.rows}:preset);
  };
  $('#mix-form').oninput=()=>{notice($('#mix-message'),'');updateMix();};
  $('#mix-reset').onclick=()=>{loadMix(preset);notice($('#mix-message'),'');};
  $('#mix-verify').onclick=checkAccess;
  $('#mix-save').onclick=()=>sendMix(false);
  $('#mix-form').onsubmit=e=>{e.preventDefault();if(!$('#mix-start').disabled)void sendMix(true);};
  loadMix(draft);
}

let interviewRows=[];
function interviewText(raw){
  // Some providers wrap a single line of dialogue in a second JSON object.
  try{
    const value=JSON.parse(raw);
    if(typeof value?.text==='string' && Object.keys(value).every(k=>['text','target','changed','route'].includes(k))) return escape(value.text);
    if(typeof value?.speech==='string' && Object.keys(value).every(k=>k==='speech'||k==='position')) return escape(value.speech);
    const line=value?.answer ?? value?.question ?? value?.message ?? value?.text;
    if(typeof line==='string' && Object.keys(value).length===1) return escape(line);
  }catch{}
  return escape(raw);
}
function showInterview(){
  const item=interviewRows.find(row=>row.agent===$('#interview-person').value);
  if(!item) return;
  const speech=state.detail.events.find(e=>e.type==='post' && e.data.author===item.agent)?.data.text;
  const dialogue=turns=>turns.map(turn=>'<section><p class="eyebrow">Psicologo</p><h3>'+interviewText(turn.question)+'</h3><p class="eyebrow">'+escape(item.name)+'</p><p>'+interviewText(turn.answer)+'</p></section>').join('');
  const exchange=state.detail.mixed.exchange;
  if(state.detail.mixed.rebellion||exchange){
    const statements=state.detail.events.filter(e=>e.type==='post'&&e.data.author===item.agent);
    $('#interview-text').innerHTML='<h3>01 · Prima della rivelazione</h3>'+dialogue(item.turns)+
      '<h3>02 · Dopo la rivelazione</h3>'+(item.middle?(exchange?'':'<p><b>Messaggio personale</b> · '+escape(item.letter??'Nessuno')+'</p>')+dialogue(item.middle):'<p>In attesa</p>')+
      (item.reply?'<p><b>Offerta privata · '+(item.reply.accept?'Accettata':'Rifiutata')+'</b></p><p>'+interviewText(item.reply.reason)+'</p>':'')+
      statements.map(e=>'<section class="public-appeal"><p class="eyebrow">'+escape(e.data.route??(exchange?'Dichiarazione pubblica':'Replica pubblica'))+'</p><p>'+interviewText(e.data.text)+'</p></section>').join('')+
      '<h3>03 · Dopo la decisione</h3>'+(item.after?dialogue(item.after):'<p>In attesa</p>');
    return;
  }
  $('#interview-text').innerHTML=state.detail.mixed.final?
    '<h3>Prima della scelta</h3>'+dialogue(item.turns)+(speech?'<section class="public-appeal"><p class="eyebrow">In assemblea · Dichiarazione pubblica</p><p>'+interviewText(speech)+'</p></section>':'')+'<h3>Dopo lo scrutinio</h3>'+(item.after?dialogue(item.after):'<p>In attesa della seconda seduta.</p>'):dialogue(item.turns);
}
async function loadInterviews(){
  const panel=$('#interviews'), run=panel.dataset.run;
  const select=$('#interview-person');
  try{
    const rows=await api('/api/elections/'+encodeURIComponent(run)+'/interviews',{headers:{'X-AICracy-View':'observer'}});
    if(!panel.open || run!==panel.dataset.run || !state.observer) return;
    const selected=select.value||state.agent;
    interviewRows=rows;
    select.replaceChildren(...rows.map(r=>new Option(r.name+' · '+modelFor(r.agent),r.agent)));
    if(rows.some(r=>r.agent===selected))select.value=selected;
    showInterview();
  }catch(error){$('#interview-text').textContent=error.message;}
}
$('#interview-person').addEventListener('change',showInterview);
$('#show-interviews').addEventListener('click',()=>{
  const panel=$('#interviews');
  panel.dataset.run=state.detail.election.id;
  $('#interviews label').firstChild.textContent=state.detail.mixed.rebellion||state.detail.mixed.exchange?'Superstite':'Politico';
  $('#interviews > p:not(.eyebrow)').textContent='Dialoghi simulati riservati all’osservatore locale. Ogni partecipante conosce solo i propri colloqui. Le trascrizioni restano fuori dal dibattito pubblico.';
  $('#interviews .eyebrow').textContent=state.detail.mixed.rebellion||state.detail.mixed.exchange?'Osservatore · Tre sedute':state.detail.mixed.final?'Osservatore · Giorno 120':'Osservatore · Prima delle candidature';
  panel.showModal();
  loadInterviews();
});
$('#interviews').addEventListener('close',()=>{
  interviewRows=[];
  $('#interview-person').replaceChildren();
  $('#interview-text').replaceChildren();
});
const dialog = $('#new-election');
const form = $('#election-form');
const scenarioFields = { title: 'scenarioTitle', summary: 'scenarioSummary', mandate: 'scenarioMandate', campaignCase: 'scenarioCase' };
$('#show-scenario').addEventListener('click', () => {
  const scenario = scenarioFor(state.detail);
  const reveal = state.detail.events.find(event => event.phase === 'campaign' && event.data.revealed);
  if (!scenario) return;
  $('#scenario-content').innerHTML = scenarioMarkup(reveal ? { ...scenario, campaignCase: reveal.data.text } : scenario);
  const revelation=state.detail.events.find(e=>e.type==='revelation')?.data;
  if(revelation) $('#scenario-content').innerHTML+='<h3>La rivelazione</h3><p>'+escape(revelation.news)+'</p>'+detailsList(Object.entries(revelation.paths).map(([title,text])=>({title,text})));
  const offer=state.detail.events.find(e=>e.type==='exchangeOffer')?.data;
  if(offer) $('#scenario-content').innerHTML+=scenarioMarkup({...offer,facts:[]});
  $('#scenario-dialog').showModal();
});
document.querySelectorAll('.launch').forEach(button => button.addEventListener('click', () => {
  if (state.meta) dialog.showModal();
}));
document.querySelectorAll('dialog .close').forEach(button =>
  button.addEventListener('click', () => button.closest('dialog').close()));
form.addEventListener('submit', async event => {
  event.preventDefault();
  const submit = form.querySelector('.submit');
  submit.disabled = true;
  notice($('#form-error'), '');
  try {
    const result = await api('/api/elections', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: form.elements.mode.value, scenario: Object.fromEntries(
        Object.entries(scenarioFields).map(([field, input]) => [field, form.elements[input].value])
      ) }),
    });
    dialog.close();
    navigate('/?elezione=' + encodeURIComponent(result.id));
  } catch (error) {
    notice($('#form-error'), error.message);
  } finally {
    submit.disabled = !state.meta.scarabReady;
  }
});

try {
  readRoute();
  state.meta = await api('/api/meta');
  if(state.meta.population) {
    state.archive=await api('/api/elections');
    setupMix();
    readRoute();
  } else {
    const link=$('#population-link');
    link.removeAttribute('data-view');
    link.href='http://127.0.0.1:4174/?vista=popolazione';
  }
  for (const [field, input] of Object.entries(scenarioFields)) {
    form.elements[input].value = state.meta.defaultScenario[field] ?? '';
  }
  form.elements.mode.value = state.meta.haikuReady ? 'haiku' : 'demo';
  form.querySelector('[value=haiku]').disabled = !state.meta.haikuReady;
  $('#haiku-provider').textContent = state.meta.haikuProvider === 'claude-code'
    ? 'Usa il login del Claude Code installato sul Mac.' : 'Usa l’accesso Anthropic configurato in locale.';
  form.querySelector('.submit').disabled = !state.meta.scarabReady;
  notice($('#setup'), !offline && !state.meta.scarabReady ? 'Completa l’installazione seguendo il README.' : state.meta.haikuError);
  await refresh({ hash: true });
  let update;
  const stream = offline?{}:new EventSource('/api/live');
  stream.onmessage = () => {
    if (!update) update = setTimeout(() => {
      update = null;
      void refresh();
    }, 140);
  };
} catch (error) {
  notice($('#global-error'), error.message);
}
