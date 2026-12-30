import {SaveQuote,PrivateTickets} from './PrivateTickets.jsx';
import {useEffect,useState} from 'react';
import {ticketAudit,customStudy,comparePrice,currentTickets,day,fresh,hourMX,labels,pairName,sports,title,mxDay,pct,selection,version,when,diversify,sensitivity,exposure,quality,open,marketState,blockReason,reasons,spreadSport} from './utils/parlays.js';
import './parlays.css';

const dayFormat=new Intl.DateTimeFormat('es-MX',{day:'numeric',weekday:'long',month:'short',timeZone:'UTC'});
function dateLabel(date,now) {
  const prefix=date===mxDay(now)?'Hoy · ':date===mxDay(now+day)?'Mañana · ':'';
  return prefix+dayFormat.format(new Date(date+'T12:00:00Z'));
}

function Exposure({active,feed,now,date}) {
  const r=exposure(active.filter(t=>t.date===date));
  const blocked=[...feed.tickets,...(feed.paused??[])].filter(t=>open(t,now) && blockReason(t,feed.games,now));
  const missing=(feed.withdrawn??[]).filter(t=>when(t.end)>now);
  if (!fresh(feed.asOf,now)) return null;
  return <aside className="pl-risk">
    {!!r.tickets && <>
      <b>Riesgo compartido · {date}</b>
      <p>{r.tickets} boletos en la jornada · {r.games} partidos · {r.unique} selecciones distintas de {r.total}</p>
      {r.shared.map(g=><p key={g.event}>{g.home} vs {g.away} aparece en <strong>{g.count} de {r.tickets}</strong>.</p>)}
    </>}
    {!!(blocked.length+missing.length) && <details>
      <summary>Boletos suspendidos en todas las fechas ({blocked.length+missing.length})</summary>
      {[...blocked,...missing].map(t=><p key={t.id}>{t.date} · {t.id} · {reasons[t.legs?blockReason(t,feed.games,now):'missing']}</p>)}
    </details>}
  </aside>;
}

function Impact({audit}) {
  if (!audit) return null;
  return <div className="pl-risk">
    <b>Mayor impacto al retirar una selección</b>
    {audit.largest.map(i=>{
      const v=audit.impact[i];
      return <p key={i}>{v.selection} · {v.dependent?'Modelo conjunto · ':''}Sin ella {pct(v.without)} (+{v.gainPP.toFixed(1)} pp). Probabilidad estimada de que falle si aciertan las demás · {pct(v.conditionalLoss)}.</p>;
    })}
    <small>Al cambiar el boleto también cambia su cuota. El incremento en acierto no mide rentabilidad.</small>
  </div>;
}

function Builder({pool,games,now,onSave}) {
  const [price,setPrice]=useState('');
  const [chosen,setChosen]=useState([]);
  const options=new Map();
  for (const t of pool) for (const l of t.legs) {
    const id=JSON.stringify([l.event,l.start,l.market,l.side,l.line,l.observedAt,l.p]);
    options.set(id,l);
  }
  const legs=chosen.map(id=>options.get(id));
  const result=customStudy(legs,games,now);
  if (!options.size && !chosen.length) return null;
  return <details className="pl-comparison">
    <summary>Revisar mi combinación · 2 a 4 selecciones</summary>
    <p>Elige entre las selecciones vigentes de esta fecha. Esta simulación es local y queda fuera del registro.</p>
    {Array.from(options,([id,l])=><label key={id} className="pl-choice">
      <input type="checkbox" checked={chosen.includes(id)} disabled={!chosen.includes(id) && chosen.length>=4}
        onChange={e=>{setPrice('');setChosen(e.target.checked?[...chosen,id]:chosen.filter(x=>x!==id));}}/>
      {l.home} vs {l.away} · {selection(l)} · {pct(l.p)}
    </label>)}
    <button onClick={()=>setChosen([])}>Limpiar selección</button>
    <div aria-live="polite">{result?<><p>Probabilidad conjunta {pct(result.p)} · Equilibrio teórico {(1/result.p).toFixed(3)} · {result.method==='score'?'Dependencia por marcador':'Independencia supuesta entre partidos'}</p>
      <Impact audit={result.audit}/>
      <label className="pl-row">Cuota decimal total<input inputMode="decimal" value={price} maxLength={9} onChange={e=>setPrice(e.target.value.trim())}/></label>
      <SaveQuote key={JSON.stringify(chosen)} price={price} ticket={result} games={games} onSave={onSave}/></>:chosen.length>=2?<p>Selecciones incompatibles, suspendidas o sin modelo conjunto. Revisa el boleto.</p>:null}</div>
  </details>;
}

function Ticket({ticket:t,games,now,onSave}) {
  const [price,setPrice]=useState('');
  const comparison=comparePrice(t.p,price);
  const same=t.kind==='same';
  const comparisons=sensitivity(t,games);
  return <article className="pl-ticket">
    <div className="pl-row">
      <h3>{title(t)}</h3>
      <small>{t.id}</small>
    </div>
    <div className="pl-metrics">
      <div><span>Acierto estimado</span><strong>{pct(t.p)}</strong></div>
      <div><span>Riesgo de perder</span><strong>{pct(1-t.p)}</strong></div>
      <div><span>Cuota de equilibrio</span><strong>{(1/t.p).toFixed(3)}</strong></div>
    </div>
    <div className="pl-bar"><div style={{width:(100*t.p)+'%'}} /></div>
    <p>{same?'Probabilidad conjunta calculada sobre los marcadores a 90 minutos.':
      'Se asume independencia entre partidos. Fútbol a 90 min, NBA, NFL y NCAAF con prórroga y MLB con entradas extra.'}</p>
    <ol>{t.legs.map((l,i)=><li key={l.event+l.market}>
      <div>
        <span>{hourMX(when(l.start))} · {sports[l.sport]} · {l.home} vs {l.away}</span>
        <b>{selection(l)}</b>
        <span>{l.source} · {mxDay(when(l.observedAt))} {hourMX(when(l.observedAt))}</span>
        <span>{quality(l,games.find(g=>g.event===l.event),now)}</span>
      </div>
      <div><b>{pct(l.p)}</b><span>Sin esta {pct(t.without[i])}</span></div>
    </li>)}</ol>
    <Impact audit={ticketAudit(t,games,now)}/>
    {comparisons.length>0 && <details className="pl-comparison">
      <summary>Sensibilidad de la estimación</summary>
      {comparisons.map(line=><p key={line}>{line}</p>)}
    </details>}
    {Number.isFinite(t.initial) && t.initial!==t.p && <p>Estimación registrada al publicar · {pct(t.initial)}</p>}
    <div className="pl-bottom">
      <details>
        <summary>Comparar con la cuota de mi boleto</summary>
        <label className="pl-row">Cuota decimal total
          <input value={price} inputMode="decimal" placeholder="Decimal" autoComplete="off" maxLength={9}
            onChange={e=>setPrice(e.target.value.trim())}/>
        </label>
        <p aria-live="polite">{comparison?
          'Esa cuota exige '+pct(comparison.required)+' de acierto para quedar en equilibrio. Diferencia del modelo '+(comparison.margin*100).toFixed(1)+' puntos porcentuales.':
          price?'Usa una cuota decimal total mayor que 1.':'Introduce la cuota total ofrecida por tu casa.'}</p>
        <SaveQuote price={price} ticket={t} games={games} onSave={onSave}/>
      </details>
    </div>
  </article>;
}

function History({stats}) {
  const r=stats.total;
  return <section className="pl-history">
    <h3>Historial experimental</h3>
    <p>{r.registered} registrados · {r.confirmed} con publicación acreditada antes del inicio · {r.pending} pendientes</p>
    <div className="pl-table"><table>
      <thead><tr><th>Tipo</th><th>Resueltos</th><th>Aciertos</th><th>Tasa real</th><th>Estimada</th><th>Falló una</th><th>Brier</th></tr></thead>
      <tbody>{Object.entries(stats.byKind).map(([k,v])=><tr key={k}><th>{labels[k]}</th>
        <td>{v.settled} / {v.registered}</td><td>{v.settled?v.wins:'—'}</td><td>{pct(v.hitRate)}</td>
        <td>{pct(v.expected)}</td><td>{v.settled?v.missedOne:'—'}</td><td>{v.brier?.toFixed(3)??'—'}</td></tr>)}</tbody>
    </table></div>
    {Object.keys(stats.byPair??{}).length>0 && <details>
      <summary>Ver resultados por cruce de deportes</summary>
      {Object.entries(stats.byPair).map(([k,v])=><p key={k}>{pairName(k)} · {v.settled} resueltos de {v.registered} · Acierto {pct(v.hitRate)}</p>)}
    </details>}
    <p>La comparación usa la estimación inicial de los boletos resueltos. Un Brier más bajo indica menor error.
      Las combinaciones pueden compartir partidos. El retorno queda pendiente hasta verificar precios e importes.</p>
  </section>;
}

export default function Parlays() {
  const [now,setNow]=useState(Date.now);
  const [data,setData]=useState(null);
  const [date,setDate]=useState('');
  const [kind,setKind]=useState('all');
  const [refresh,setRefresh]=useState(0);
  const [journalRevision,setJournalRevision]=useState(0);
  const onSave=()=>setJournalRevision(n=>n+1);
  useEffect(()=>{
    const ctrl=new AbortController();
    const get=async path=>{
      const r=await fetch('/'+path+(path==='api/parlays'?'':'.json'),{cache:'no-store',signal:ctrl.signal});
      if (!r.ok) throw Error('Sin informe');
      const json=await r.json();
      if (json.version!==version) throw Error('Versión incompatible');
      return json;
    };
    const board=get('api/parlays').catch(async ()=>{
      const feed=await get('parlays');
      return {...feed,games:feed.games.map(g=>g.sport==='nba'?{...g,availability:null}:spreadSport(g.sport)?{...g,check:null}:g)};
    });
    Promise.all([board,get('parlay-performance')]).then(([feed,stats])=>{
      if (!ctrl.signal.aborted) { setNow(Date.now()); setData({feed,stats}); }
    }).catch(()=>{if (!ctrl.signal.aborted) setData({error:true});});
    const timer=setInterval(()=>setNow(Date.now()),1000);
    const wake=()=>{setNow(Date.now());if (!document.hidden) setRefresh(n=>n+1);};
    document.addEventListener("visibilitychange",wake);
    const poll=setInterval(()=>{if (!document.hidden) setRefresh(n=>n+1);},180000);
    return ()=>{ctrl.abort();document.removeEventListener("visibilitychange",wake);clearInterval(timer);clearInterval(poll);};
  },[refresh]);
  if (!data) return <p role="status">Consultando combinaciones…</p>;
  if (data.error) return <div className="pl-lab" role="alert">No se pudo consultar el piloto. <button onClick={()=>setRefresh(n=>n+1)}>Reintentar</button></div>;
  const {feed,stats}=data;
  const active=currentTickets(feed,now);
  const filtered=active.filter(t=>kind==='all'||kind==='diverse'||kind===t.kind);
  const dates=[...new Set(filtered.map(t=>t.date))].sort();
  const selected=dates.includes(date)?date:dates[0];
  const byDate=filtered.filter(t=>t.date===selected);
  const tickets=kind==='diverse'?diversify(byDate):byDate;
  return <section className="pl-lab" aria-label="Laboratorio de parlays">
    <div className="pl-row pl-head">
      <div>
        <span className="pl-overline">Piloto experimental</span>
        <h2>Laboratorio de parlays</h2>
        <p>Corte del {mxDay(when(feed.asOf))} a las {hourMX(when(feed.asOf))} · Hora CDMX</p>
      </div>
      {dates.length>0 && <select aria-label="Fecha de los partidos" value={selected} onChange={e=>setDate(e.target.value)}>
        {dates.map(d=><option key={d} value={d}>{dateLabel(d,now)}</option>)}
      </select>}
    </div>
    <div className="pl-coverage" aria-label="Partidos con modelo vigente">
      <b>Partidos con datos</b>
      {Object.entries(sports).map(([s,label])=><span key={s}>{label} <b>{fresh(feed.asOf,now)?
        feed.games.filter(g=>g.sport===s && marketState(g,now)==='ok').length:'—'}</b></span>)}
    </div>
    {kind==='nba' && feed.games.filter(g=>g.sport==='nba' && when(g.start)>now && marketState(g,now)!=='ok')
      .map(g=><p key={g.event}>{g.home} vs {g.away} · {reasons[marketState(g,now)]}</p>)}
    <div className="pl-types">{Object.entries({all:'Todos',diverse:'Sin repetir equipos',same:labels.same,...labels}).map(([k,title])=>
      <button key={k} type="button" aria-pressed={kind===k} onClick={()=>{setKind(k);setDate(selected??'');}}>{title}</button>)}</div>
    {kind==='diverse' && !!byDate.length && <p>{tickets.length} de {byDate.length} boletos de la jornada sin repetir partidos ni equipos. Se evitan partidos y equipos repetidos. Esto no garantiza aciertos.</p>}
    {kind==='mixed' && <p>Los mixtos combinan dos deportes en la misma fecha CDMX. Se guarda un boleto por pareja de deportes y fecha.</p>}
    <PrivateTickets revision={journalRevision+'-'+refresh} now={now}/>
    <Builder onSave={onSave} key={selected} pool={active.filter(t=>t.date===selected)} games={feed.games} now={now}/>
    <Exposure active={active} feed={feed} now={now} date={selected}/>
    <p>Sin cuota conjunta verificada. El equilibrio es teórico. «Sin esta» muestra el acierto estimado si quitas esa selección.</p>
    {tickets.length?<div className="pl-grid">{tickets.map(t=><Ticket key={t.id} onSave={onSave} ticket={t} games={feed.games} now={now}/>)}</div>:
      <p role="status" className="pl-empty">{fresh(feed.asOf,now)?'Sin combinaciones previas al partido con datos suficientes para este filtro.':'El corte venció. Esperando una actualización de las fuentes.'}</p>}
    <History stats={stats}/>
    <p>En tu chat privado usa <code>/parlay riesgo</code>, <code>/parlay mixto</code>, <code>/parlay mismo</code> o <code>/parlay validar ID</code> para consultar el último corte. <a href="https://github.com/rodarteggc-png/stats-ai/blob/main/docs/PARLAY_AI.md">Guía del piloto</a></p>
  </section>;
}
