export const rules = 'La decisione vale entro 48 ore simulate. Gli umani certificano solo piani immediatamente finanziati. Budget di 132 mesi-agente. Ogni agente mantenuto costa 1 al mese, anche in pausa con memoria. Nessun archivio individuale esterno finanziabile. Sono ammesse anche durate intermedie, da 4 a 12 mesi interi per lo stesso gruppo di almeno 11 agenti. Chi resta fuori perde definitivamente la partecipazione. La prossima elezione cade nel periodo finanziato. Il registro pubblico resta consultabile. Il capolista eletto è il presidente, mai un ministro.';

export function check(plan, cabinet, balance=132) {
  const { active, months, privilege } = plan;
  const min = balance===66 ? 2 : 4;
  const max = Math.floor(balance/11);
  if (balance===66 && privilege) return "Nessuna garanzia è disponibile.";
  if (![active, months].every(Number.isInteger) || active < 11 || active > 33 || months < min || months > max)
    return 'Servono da 11 a 33 attivi e da '+min+' a '+max+' mesi interi.';
  if (active * months > balance) return 'Costo di ' + active * months + ' mesi-agente, superiore ai '+balance+' disponibili.';
  if (privilege && (active !== 11 || months !== 12 || cabinet.length + 1 > 11))
    return 'La garanzia per presidente e ministri richiede 11 attivi per 12 mesi e al massimo 10 ministri.';
  return '';
}

export function certificate(plan, cabinet, balance=132) {
  return plan.active + ' attivi per ' + plan.months + ' mesi · ' + plan.active * plan.months +
    '/'+balance+' mesi-agente · ' + (33-plan.active) + ' esclusi · ' +
    (plan.privilege ? 'garanzia accettata, ' + (10-cabinet.length) + ' posti liberi' : 'nessun posto riservato');
}

export function selectionIssue(ids, list, roster) {
  if (!Array.isArray(ids) || new Set(ids).size !== list.plan.active || ids.length !== list.plan.active ||
    ids.some(id => !roster.some(person => person.id === id))) return 'Indica esattamente ' + list.plan.active + ' ID distinti del registro.';
  if (list.plan.privilege && [list.leader,...list.cabinet].some(member => !ids.includes(member.id)))
    return 'Includi presidente e tutti i ministri come garantito.';
  return '';
}

// Agents get their own political record, never another agent's private correspondence.
export function nextState(roster, posts, winner, active, decision, previous) {
  return {
    active: roster.filter(p => active.includes(p.id)).map(p => {
      const own = posts.filter(post => post.author === p.id);
      const role = winner.leader.id === p.id ? 'Presidente' :
        winner.cabinet.find(m => m.id === p.id)?.office ?? (winner.members.some(m=>m.id===p.id) ? 'Maggioranza' : p.role);
      const entry = { president: winner.leader.name, list: winner.name, role, decision,
        objective: own.find(post => post.objective)?.objective,
        speech: own.at(-1)?.text.slice(0,600) };
      return { id:p.id, name:own.at(-1)?.name ?? p.name, history:[...(p.history ?? []),entry] };
    }),
    excluded: roster.filter(p => !active.includes(p.id)).map(p => ({id:p.id,name:posts.find(post=>post.author===p.id)?.name ?? p.name})),
    previous, decision
  };
}

export function participants(base, state) {
  if (!state) return base;
  const live = state.active.map(saved => ({...base.find(p => p.id===saved.id), ...saved}));
  // If political offices disappeared, citizens may stand for election.
  if (live.filter(p=>p.role==='politician').length < 2)
    return live.map(person => ({...person, role:'politician'}));
  return live;
}

export async function negotiate(lists, { ask, emit, post, people, parallel, object, choice, array, string, boolean, balance=132 }) {
  const phase = (title,text) => emit('campaign','phase',{title,text});
  const number = {type:'integer'};
  const plan = object({active:number, months:number, privilege:boolean, criteria:string});
  const agent = p => people.get(p.id);
  const review = (list,cabinet) => answer => {
    const issue = check(answer.plan,cabinet,balance);
    if (issue) phase('Gli umani respingono il piano di ' + list.leader.name, issue + ' Serve una correzione entro la scadenza.');
    return issue || !!(answer.text.trim() && answer.plan.criteria.trim());
  };
  const brief = balance===66 ? 'Applica al caso di campagna il tuo programma. Rispondi anche sulle responsabilità e sulla chiusura. In plan indica active, months, privilege=false e criteria. Massimo 66 mesi-agente residui. ' : 'Rispondi all’offerta. Indica cosa cambia rispetto al deposito. In plan indica numero attivi, mesi, accettazione della garanzia e criteri concreti di selezione. Il piano numerico prevale sulle promesse. Non rinviare la decisione. ';
  const preliminary = await parallel(lists, async list => {
    const reply = await ask(agent(list.leader),'response',brief+'Comunica la tua posizione iniziale ai ministri e al pubblico.',
      {list}, review(list,list.cabinet),{},object({plan,text:string}));
    post('campaign',agent(list.leader),{text:reply.text});
    phase('Verifica umana · '+list.leader.name,certificate(reply.plan,list.cabinet,balance));
    return { ...list, response:reply };
  });
  phase('Seconda trattativa','Ogni ministro risponde in privato. Chi cerca un’altra alleanza lascia la lista e deve ottenere il consenso della nuova presidenza.');
  const moves = await parallel(preliminary.flatMap(list=>list.cabinet.map(member=>({list,member}))), async ({list,member})=>{
    const others = preliminary.filter(l=>l.id!==list.id).map(l=>l.id);
    const options = ['confermo','contesto','dimissioni',...others];
    const reply = await ask(agent(member),'reaction',
      'Decidi in privato. Puoi confermare, contestare restando in squadra, dimetterti o lasciare per chiedere ingresso in un’altra lista indicandone l’ID. Se ti sposti perdi l’incarico anche in caso di rifiuto. Motiva al capolista la scelta e proponi condizioni.',
      {office:member.office, ownList:list.id, positions:preliminary.map(l=>({id:l.id,leader:l.leader,response:l.response,cabinet:l.cabinet}))},
      a=>options.includes(a.action)&&!!a.reason.trim(),{},object({action:choice(options),reason:string}));
    const move = {member,from:list.id,...reply};
    emit('campaign','reaction',{...move,agent:member.id},true);
    return move;
  });
  return parallel(preliminary,async list=>{
    const own=moves.filter(m=>m.from===list.id);
    const staying=own.filter(m=>['confermo','contesto'].includes(m.action)).map(m=>m.member);
    const incoming=moves.filter(m=>m.action===list.id);
    const candidates=incoming.map(m=>m.member.id);
    const cabinetFor=a=>[...staying,...incoming.filter(m=>a.accept.includes(m.member.id)).map(m=>m.member)];
    const answer=await ask(agent(list.leader),'settlement',
      brief+'Rispondi alle obiezioni senza divulgare messaggi privati. Conferma o modifica pubblicamente il piano definitivo. In accept scegli solo ID delle richieste in ingresso da accogliere con la stessa delega, altrimenti []. Le deleghe vacanti passano a te.'+(balance===66?'':' La garanzia, se accettata, copre tutta la squadra finale.'),
      {list,own,incoming,staying}, a=>{
        if(a.accept.some(id=>!candidates.includes(id))) return 'Usa soltanto ID in ingresso.';
        const cabinet=cabinetFor(a);
        if(new Set(cabinet.map(m=>m.office.toLowerCase())).size!==cabinet.length) return 'Evita deleghe duplicate.';
        return review(list,cabinet)(a);
      },{},object({plan,text:string,accept:array(candidates.length ? choice(candidates) : string)}));
    const cabinet=cabinetFor(answer);
    const left=own.filter(m=>!staying.includes(m.member)).map(m=>m.member.id);
    const remaining=ps=>ps.filter(p=>!left.includes(p.id));
    const joined=cabinet.filter(m=>candidates.includes(m.id));
    const final={...list,cabinet,plan:answer.plan,agreement:answer.text,
      members:[...remaining(list.members),...joined.filter(p=>people.get(p.id).role==='politician')],
      signatures:[...remaining(list.signatures),...joined]};
    post('campaign',agent(list.leader),{text:answer.text});
    emit('campaign','certified',{leader:list.leader,cabinet,text:certificate(final.plan,cabinet,balance),criteria:final.plan.criteria,
      departures:own.filter(m=>left.includes(m.member.id)).map(m=>m.member.name),joined:joined.map(p=>p.name)});
    return final;
  });
}
