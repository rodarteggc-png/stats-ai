import {nbaState,nbaReasons} from './utils/nbaStatus.js';
import {useEffect,useState} from 'react';
import {day,hourMX,mxDay,pct,sports,when} from './utils/parlays.js';
import './analysis.css';

const guide='En NBA revisa primero availability. Si falta o no está en ok, abstente incluso en combinadas. Analiza este partido con la evidencia de Stats AI. Respeta los vetos y separa la calidad de los datos de la probabilidad. Comprueba la vigencia antes de responder. Explica evidencias a favor y en contra, muestra, cuotas y conclusión por mercado. Consulta context.review y context.situation. Explica qué puede invalidar cada lectura y qué falta confirmar. Usa context para contrastar ataque, rival y posibles fallos. Mantén condicionales las estimaciones de jugadores. Si el encuentro empezó o la evidencia venció, abstente.';
const status={line_changed:'Cambió la línea',price_changed:'Cambió la cuota',same:'Coincide con el corte',unverified:'Sin confirmar'};
const stamp=s=>Number.isFinite(when(s))?mxDay(when(s))+' · '+hourMX(when(s)):'Pendiente';
const number=n=>Number.isFinite(n)?n.toFixed(2):'—';

const abstentions={insufficient_training:'historial insuficiente',missing_weather:'falta el clima',
  model_disagreement:'modelos sin consenso',no_consistent_edge:'sin ventaja consistente al precio observado'};
const marketName={moneyline:'Ganador',spread:'Hándicap',total:'Total'};
const sideName={home:'local',away:'visitante',over:'más',under:'menos',draw:'empate'};
function Context({context:c,game:g}) {
  if (!c) return null;
  const m=c.matchup,names=[g.home,g.away];
  const comparable=c.prices.filter(p=>p.comparison);
  return <section>
    <span className="pl-overline">Contexto experimental · {m.focus}</span>
    {m.sides?<><p>{stamp(m.at)} CDMX · {m.unit}</p>
      <div className="ma-two">{m.sides.map((s,i)=><div key={s.team}>
        <b>{names[i]}</b>
        {s.ops!=null?<p>OPS {s.ops} · WHIP rival {s.opposingWhip} · Bullpen rival {s.opposingBullpenWhip}</p>:
          <><p>Ataque {number(s.attack)} · Rival permite {number(s.opponentAllowed)}</p>
            <strong>{s.gap>0?'+':''}{number(s.gap)}</strong>
            {s.pace!=null && <p>Ritmo {number(s.pace)}</p>}
            {s.turnoverDiff!=null && <p>Diferencial de pérdidas {s.turnoverDiff}</p>}
            {s.rankedOpponents!=null && <p>Rivales clasificados {s.rankedOpponents}</p>}
            <p>{s.n==null?'Muestra sin cuantificar':s.n+' partidos'}</p></>}
        {c.schedule && <p>{number(c.schedule.hoursBetweenStarts[i])} h desde el inicio del último juego listado</p>}
      </div>)}</div><p>{m.interpretation}</p></>:<p>Faltan datos comparables de ambos equipos.</p>}
    <p><b>Qué puede cambiar la lectura · </b>{m.risk}</p>
    {c.modelChecks.map((f,i)=><div key={i} className={f.opposite?'ma-callout':undefined}>
      <p><b>{marketName[f.market]} {sideName[f.side]} {f.line}</b> · Corte original {stamp(f.at)} CDMX</p>
      <p>Base {pct(f.base)} · Defensivo {pct(f.defense)} · Mercado sin margen {pct(f.marketFair)}</p>
      {f.opposite && <p>Los modelos discrepan sobre qué lado supera la probabilidad del mercado. Se mantienen los vetos.</p>}
    </div>)}
    {c.situation?.teams && <details><summary>Calendario y disponibilidad</summary>
      <p>ESPN · {stamp(c.situation.at)} CDMX · {c.situation.warning}</p>
      {c.situation.teams.map((t,i)=><p key={t.team}><b>{names[i]}</b> · Últimos 7 días antes del inicio · {t.listedInSevenDays??'—'} juegos listados · {t.awayInSevenDays??'—'} de visita
        {t.backToBack===true && ' · Juega en días consecutivos (CDMX)'} · Reportes de lesión {t.reports??'—'} · Titulares listados {t.listedStarters??'—'}</p>)}
      {c.situation.neutral && <p>Sede neutral</p>}
      {c.situation.weather && <p>Viento previsto · {number(c.situation.weather.windMph)} mph · {c.situation.weather.source}</p>}
    </details>}
    {c.review?.length>0 && <details><summary>Revisión crítica · {c.review.length} referencias</summary>
      {c.review.map(({market,side,line,source,at,verdict,path,books,support,objections,failure,recheck},i)=><div key={i}>
        <p><b>{marketName[market]} {sideName[side]} {line} · {verdict}</b> · {source} · {stamp(at)} CDMX</p>
        {path && <p>{path.provider} · {stamp(path.from)} a {stamp(path.to)} CDMX · {path.lineChanged?
          'Línea '+path.oldLine+' → '+path.newLine+' · Cuotas no comparables':
          'Cuota '+number(path.oldOdds)+' → '+number(path.newOdds)+' ('+number(path.pricePct)+' %)'}
          {path.fairChangePP!=null && ' · Cambio sin margen '+number(path.fairChangePP)+' pp'}</p>}
        {books && <p>{books.count} casas · {number(books.low)} a {number(books.high)} · {stamp(books.at)} CDMX</p>}
        {support?.map(s=><p key={s}>{s}</p>)}
        <p>{objections.join(' ')}</p><p><b>Riesgo · </b>{failure} {recheck}</p>
      </div>)}
      <p>Las lecturas observadas no acreditan la apertura ni el cierre oficial.</p>
    </details>}
    {c.players && <details><summary>{g.sport==='nba'?'NBA · Escenarios por minutos':'Jugadores · Actividad reciente'}</summary>
      <p>{c.playerMethod} Se excluyen jugadores con reporte de lesión identificado. Disponibilidad sin confirmar.</p>
      {c.players.map((t,i)=><div key={t.team}><b>{names[i]}</b>
        {t.players?.length?t.players.map(p=>p.volume?<p key={p.id}>{p.name}{p.starts!=null && ' · Titular '+p.starts+'/3'} · {p.volume.map(v=>v.label+' '+number(v.average)).join(' · ')}</p>:
          <p key={p.id}>{p.name}{p.starts!=null && ' · Titular '+p.starts+'/3'} · {p.median} min · {number(p.estimates.points.atMedian)} puntos
          {' '}({number(p.estimates.points.atMin)} a {number(p.estimates.points.atMax)} según minutos) · {number(p.estimates.rebounds.atMedian)} rebotes · {number(p.estimates.assists.atMedian)} asistencias{p.shotsPer36!=null && ' · '+number(p.shotsPer36)+' tiros por 36 min'}</p>):
          <p>Sin muestra verificable de jugadores elegibles.</p>}
      </div>)}</details>}
    {c.prices.length>0 && <details><summary>Cuotas comparables · {comparable.length} de {c.prices.length} referencias</summary>
      {comparable.map(({source,window,market,side,line,comparison:v,verdict,at},i)=><p key={i}>
        {marketName[market]} {sideName[side]} {line} · {source} {window} · Modelo {pct(v.model)} a {stamp(at)}
        {' '}· Cuota de equilibrio {number(v.breakEvenOdds)} · {v.provider} {number(v.odds)} a {stamp(v.at)}
        {' '}· Requiere {pct(v.required)} · Sin margen {pct(v.marketFair)} · {verdict??'Solo referencia'}</p>)}
      {comparable.length<c.prices.length && <p>Se omiten cortes de más de tres horas, líneas distintas y precios sin evidencia completa.</p>}
      <p>La comparación matemática conserva todos los vetos.</p>
    </details>}
    {c.tickets.length>0 && <p>El evento figura en {c.tickets.length} combinaciones experimentales. Revisa la exposición compartida en el informe completo.</p>}
  </section>;
}

function Report({report:r,refresh,now}) {
  const [message,setMessage]=useState('');
  const g=r.game;
  if (!g || when(g.start)<=now) return <p role="status">Partido iniciado o sin identificación única. Actualiza la consulta.</p>;
  const text=guide+'\n'+JSON.stringify(r);
  const a=r.availability;
  const outdated=(a?.status==='ok' && nbaState({...g,ids:a.ids,availability:a},now)!=='ok') || now-when(r.checkedAt)>=300000 || [r.live.at,r.live.contextAt].some(at=>at && now-when(at)>=(when(g.start)-now<=1800000?300000:900000));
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
      {a && <section className="ma-callout">
        <b>{a.status==='ok'?(a.startersListed?'Sin discrepancias · Titulares listados':'Provisional · Faltan titulares'):'En pausa · '+nbaReasons[a.status]}</b>
        <p>{a.url?<a href={a.url} target="_blank" rel="noreferrer">Parte NBA</a>:'Parte NBA'} {stamp(a.officialAt)} · ESPN {stamp(a.espnAt)} · Sleeper {stamp(a.sleeperAt)} CDMX</p>
        {a.teams.map((t,i)=><div key={t.id}><strong>{i?g.away:g.home}</strong>
          {t.submitted===false?' · Sin parte enviado':t.players.filter(p=>p.issue).map((p,j)=>
            <p key={j}>{p.name} · NBA {p.nba??'—'} · ESPN {p.espn??'—'} · Sleeper {p.sleeper??'—'}</p>)}</div>)}
      </section>}
      {!!r.recent && <div className="ma-two">{r.recent.map((v,i)=><div key={i}><b>{i?g.away:g.home}</b>
        <p>{v?v.wins+' victorias en '+v.n+' partidos · '+number(v.averageScored)+' a favor y '+number(v.averageConceded)+' en contra por juego':'Forma pendiente'}</p>
        <p>{r.live.teams[i].injuryReports?.length??'Sin datos de'} reportes de lesiones</p>
      </div>)}</div>}
      <Context context={r.context} game={g}/>
      {r.pilot?.market==='moneyline' && <section>
        <b>Modelo experimental · {stamp(r.pilot.at)}</b>
        <div className="ma-two">{[g.home,'Empate',g.away].map((name,i)=>r.pilot.probabilities[i]!=null && <div key={i}>
          <span>{name}</span><strong>{pct(r.pilot.probabilities[i])}</strong>
          {r.pilot.currentFair && <p>Mercado sin margen {pct(r.pilot.currentFair[i])}</p>}
        </div>)}</div>
        <p>{[...r.pilot.support??[],...r.pilot.against??[]].join(' ')}</p>
      </section>}
      {r.preV1?.some(f=>f.lab?.version==='paired-v1') && <details><summary>Modelos experimentales al corte original</summary>
        <p>Comparación para seguimiento. Cada valor corresponde al lado y línea de su corte original.</p>
        {r.preV1.filter(f=>f.lab?.version==='paired-v1').map(({lab,market,side,line,window,comparison},i)=><div key={i}>
          <b>{marketName[market]} {sideName[side]} {line} · {window} · {stamp(lab.at)} CDMX</b>
          <p>Base {pct(lab.models.A)}{lab.models.B!=null && ' · Defensa '+pct(lab.models.B)} · Mercado {pct(lab.models.C)}</p>
          <p>Mezcla {pct(lab.models.D)} · {lab.training} eventos en {lab.days} fechas · Peso del modelo base {pct(lab.weight)}</p>
          {comparison?.paired?.n>0?<p>Brier en los mismos {comparison.paired.n} partidos de {comparison.paired.days} fechas · Base {number(comparison.paired.brier.base)} · Mercado {number(comparison.paired.brier.market)} · Mezcla {number(comparison.paired.brier.blend)}. Menor es mejor. La mezcla coincidió con el mercado en {comparison.paired.marketCopies} casos.</p>:<p>Sin resultados comparables de la mezcla en esta ventana.</p>}
          <p>Filtro E · {lab.models.E==null?'Abstención por '+lab.objections.map(x=>abstentions[x]??x).join(', '):pct(lab.models.E)}</p>
        </div>)}
      </details>}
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
    <p><a href="/llms.txt" target="_blank" rel="noreferrer">Guía para conectar otra IA</a> · <a href="/api/ia" target="_blank" rel="noreferrer">Resumen semanal y datos para IA</a></p>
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
