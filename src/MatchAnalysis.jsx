import {useEffect,useState} from 'react';
import {day,hourMX,mxDay,pct,sports,when} from './utils/parlays.js';
import './analysis.css';

const guide='Analiza este partido con la evidencia de Stats AI. Respeta los vetos y separa la calidad de los datos de la probabilidad. Comprueba la vigencia antes de responder. Explica evidencias a favor y en contra, muestra, cuotas y conclusión por mercado. Si el encuentro empezó o la evidencia venció, abstente.';
const status={line_changed:'Cambió la línea',price_changed:'Cambió la cuota',same:'Coincide con el corte',unverified:'Sin confirmar'};
const stamp=s=>Number.isFinite(when(s))?mxDay(when(s))+' · '+hourMX(when(s)):'Pendiente';
const number=n=>Number.isFinite(n)?n.toFixed(2):'—';

function Report({report:r,refresh,now}) {
  const [message,setMessage]=useState('');
  const g=r.game;
  if (!g || when(g.start)<=now) return <p role="status">Partido iniciado o sin identificación única. Actualiza la consulta.</p>;
  const text=guide+'\n'+JSON.stringify(r);
  const outdated=now-when(r.checkedAt)>=300000 || (r.live.at && now-when(r.live.at)>=(when(g.start)-now<=1800000?300000:900000));
  const copy=async()=>{
    try {await navigator.clipboard.writeText(text);setMessage('Copiado. Pega el informe en tu otro chat.');}
    catch {setMessage('Abre el informe completo y copia el texto manualmente.');}
  };
  return <article className="ma-report">
    <div className="pl-row">
      <div><span className="pl-overline">{sports[g.sport]} · {stamp(g.start)} CDMX</span>
        <h3>{g.home} vs {g.away}</h3><p>{r.live.venue??'Sede pendiente'}{r.live.neutral?' · Sede neutral':''}</p></div>
      <button onClick={refresh}>Actualizar</button>
    </div>
    {outdated?<p role="status">El informe venció. Actualiza para volver a consultar los precios.</p>:<>
      <p>Consulta {stamp(r.checkedAt)} · Escaneo general {stamp(r.scanAt)} · CDMX</p>
      <div className="ma-callout"><b>{r.conclusion==='solo vetos'?'Todos los mercados evaluados fueron vetados':r.conclusion==='insuficiente'?'Evidencia insuficiente para aprobar un pronóstico':'Revisar cada mercado por separado'}</b>
        <p>{r.missing.join(' ')}</p></div>
      {!!r.recent && <div className="ma-two">{r.recent.map((v,i)=><div key={i}><b>{i?g.away:g.home}</b>
        <p>{v?v.wins+' victorias en '+v.n+' partidos · '+number(v.averageScored)+' a favor y '+number(v.averageConceded)+' en contra por juego':'Forma pendiente'}</p>
        <p>{r.live.teams[i].injuryReports?.length??'Sin datos de'} reportes de lesiones</p>
      </div>)}</div>}
      {r.pilot?.market==='moneyline' && <section>
        <b>Modelo experimental · {stamp(r.pilot.at)}</b>
        <div className="ma-two">{[g.home,'Empate',g.away].map((name,i)=>r.pilot.probabilities[i]!=null && <div key={i}>
          <span>{name}</span><strong>{pct(r.pilot.probabilities[i])}</strong>
          {r.pilot.currentFair && <p>Mercado sin margen {pct(r.pilot.currentFair[i])}</p>}
        </div>)}</div>
        <p>{[...r.pilot.support??[],...r.pilot.against??[]].join(' ')}</p>
      </section>}
      {r.decisions.map((d,i)=><section key={i}>
        <div className="pl-row"><b>{d.pick} · {pct(d.probability)}</b><strong>{d.conclusion}</strong></div>
        <p>{stamp(d.modelAt)} · Votos {d.votes??'pendientes'} · {status[d.current.status]} · Cuota original {number(d.original.decimal)}
          {d.current.status==='line_changed'?' · Nueva línea '+d.current.line:' · Actual '+number(d.current.decimal)}</p>
        <p>{d.support.join(' ')}</p><p>{d.against.join(' ')}</p>
        <p>Escenario de fallo · {d.failure}</p>
        <p>Histórico de la misma categoría · {d.history.wins} aciertos de {d.history.n} en {d.history.events} partidos.</p>
      </section>)}
      <p>{r.warning} Los datos de lesiones pueden ser parciales. Un reporte no confirma una baja.</p>
      <div className="pl-row"><button className="ma-copy" onClick={copy}>Copiar informe para otra IA</button><span role="status">{message}</span></div>
      <details><summary>Informe completo y fuentes</summary><textarea readOnly aria-label="Informe para IA" value={text} onFocus={e=>e.target.select()}/></details>
    </>}
  </article>;
}

export default function MatchAnalysis() {
  const [now,setNow]=useState(Date.now);
  const [date,setDate]=useState(()=>mxDay(Date.now()));
  const [sport,setSport]=useState('football');
  const [event,setEvent]=useState('');
  const [refresh,setRefresh]=useState(0);
  const [games,setGames]=useState(null),[result,setResult]=useState(null);
  const [error,setError]=useState(false);
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[]);
  useEffect(()=>{
    const ctrl=new AbortController();
    const query=new URLSearchParams({sport,date,...(event?{event}:{})});
    fetch('/api/analysis?'+query,{signal:ctrl.signal,cache:'no-store'}).then(async res=>{
      if (!res.ok) throw Error();
      const r=await res.json();
      if (ctrl.signal.aborted) return;
      if (event) setResult(r);
      else setGames(r.games??[]);
    }).catch(()=>{if (!ctrl.signal.aborted) setError(true);});
    return ()=>ctrl.abort();
  },[date,sport,event,refresh]);
  function reset(id='') {
    setError(false);setResult(null);setEvent(id);
    if (!id) setGames(null);
    setRefresh(v=>v+1);
  }
  return <section className="pl-lab ma-page">
    <span className="pl-overline">Consulta experimental · Hora CDMX</span>
    <h2>Análisis por partido</h2>
    <p>Compara la decisión original con el mercado actual y lleva las fuentes al chat de tu elección.</p>
    <div className="ma-controls">
      <label>Deporte<select value={sport} onChange={e=>{setSport(e.target.value);reset();}}>
        {Object.entries(sports).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      <label>Fecha<select value={date} onChange={e=>{setDate(e.target.value);reset();}}>
        {Array.from({length:9},(_,i)=>mxDay(now+i*day)).map(d=><option key={d}>{d}</option>)}</select></label>
      <label>Partido<select value={event} disabled={!games?.length} onChange={e=>reset(e.target.value)}>
        <option value="">Selecciona un partido</option>
        {games?.filter(g=>when(g.start)>now).map(g=><option key={g.event} value={g.event}>{hourMX(when(g.start))} · {g.home} vs {g.away}</option>)}
      </select></label>
    </div>
    {error?<p role="alert">Consulta no disponible. <button onClick={()=>reset()}>Reintentar</button></p>:
      !games || (event && !result)?<p role="status">Consultando fuentes…</p>:
      result?<Report report={result} now={now} refresh={()=>reset(event)}/>:
      !games.some(g=>when(g.start)>now)?<p role="status">Sin partidos con cobertura para estos filtros.</p>:null}
  </section>;
}
