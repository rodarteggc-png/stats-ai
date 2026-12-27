import {useEffect,useState} from 'react';
import {spec} from './utils/challenger.js';
import {summarize,compare} from './utils/performance.js';
import './performance.css';

const names={final:'Final pendiente o inválido',publication:'Publicación sin comprobar',duplicate:'Identificador repetido',repeat:'Evento repetido',evidence:'Evidencia incompleta',invalid:'Resultado o estimación no evaluable',nba:'NBA',nfl:'NFL',ncaaf:'NCAAF',mlb:'MLB',soccer:'Fútbol',total:'Total',spread:'Hándicap',moneyline:'Ganador',unknown:'Sin clasificar',
  approved:'Aprobados',rejected:'Descartados',official:'Oficial',burned_odds:'Cuota deteriorada',consensus_votes:'Sin consenso',ev_below_min:'Valor esperado bajo',
  notOriginal:'Sin alerta original',unverifiedOdds:'Cuota sin procedencia',missingPriceEvidence:'Sin segunda observación válida',pending:'Pendiente',
  ev_unavailable:'EV no verificable',outsideWindow:'Fuera de ventana',missingRevision:'Falta versión de código',
  missingOpposite:'Falta la línea o cuota contraria',unsupportedMarket:'Mercado o periodo excluido',
  invalidPrediction:'Predicción inconsistente',missingPublication:'Publicación por comprobar',latePublication:'Publicación tardía',
  reconciledKickoff:'Horario conciliado fuera de A/B',possibleDoubleRound:'Posible doble redondeo',
  rankLabel:'Ranking distinto sin IDs en segunda lectura',lineMoved:'Línea movida',
  espnPrices:'Cuotas ESPN',espnResults:'Resultados ESPN',
  espnSchedule:'Calendarios ESPN',espnBoxscore:'Estadísticas ESPN',mlbSchedule:'Calendarios MLB',
  scoreMismatch:'Marcador inconsistente',duplicateDecision:'Decisión duplicada',challengerFailed:'Error de B',
  differentQuote:'Cuota o línea distinta',invalidPriceTime:'Precio fuera de ventana',wrongEvent:'Evento distinto',unverifiedResult:'Resultado sin verificar',
  notPrematch:'Sin registro previo',invalidOdds:'Cuota inválida',invalidProbability:'Probabilidad inválida',WON:'Acierto',LOST:'Fallo',PUSH:'Reembolso'};
const label=k=>names[k]??k?.replaceAll('_',' ')??'—';
const num=(v,d=1,s='')=>Number.isFinite(v)?v.toFixed(d)+s:'—';
const pct=v=>num(v,1,'%');
const date=t=>Number.isFinite(Date.parse(t))?new Date(t).toLocaleString('es-MX',{timeZone:'America/Mexico_City',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}):'—';
const unique=(rows,k)=>[...new Set(rows.map(r=>r[k]).filter(Boolean))];
function Metric({title,value,note}) {
  return <div className="pm-card"><small>{title}</small><strong>{value}</strong><small>{note}</small></div>;
}
function Study({study,rows}) {
  const book=k=>({all:'Conjunto frente al modelo',bet365:'Bet365',betmgm:'BetMGM',draftkings:'DraftKings',caesars:'Caesars',fanduel:'FanDuel',fanatics:'Fanatics'})[k]??k;
  const observed=rows.filter(r=>r.board).sort((a,b)=>Date.parse(b.board.at)-Date.parse(a.board.at));
  return <div className="pm-box">
    <div className="pm-head"><h3>Comparación de casas</h3><small>Global · ScoresAndOdds · {study.version}</small></div>
    <div className="pm-grid">
      <Metric title="Dos o más casas" value={study.multiple+' / '+study.tracked} note="Misma línea en la primera lectura"/>
      <Metric title="Últimos 90 minutos" value={study.closing} note={study.pairedPrices+' pares de precios de la misma casa'}/>
      <Metric title="Pronósticos guardados" value={study.forecasts} note={study.pending+' pendientes de resultado'}/>
    </div>
    <p>Lecturas previas al inicio. La hora indica cuándo se descargó la tabla. Cada casa debe ofrecer ambos lados de la misma línea.</p>
    {observed.length>0&&<details><summary>Consultar cuotas por partido · {observed.length}</summary>
      <div className="pm-scroll"><table><thead><tr><th>Lectura CDMX</th><th>Partido</th><th>Selección</th><th>Momios originales</th><th>Otra línea</th><th>Variación hasta el cierre</th></tr></thead>
      <tbody>{observed.map((r,i)=><tr key={i}><td>{date(r.board.at)}</td><td>{r.game}</td><td>{r.pick}</td>
        <td>{r.board.quotes.map(q=>book(q.book)+' '+q.american).join(' · ')||'—'}</td>
        <td>{r.board.moved.map(q=>book(q.book)+' '+q.line).join(' · ')||'—'}</td>
        <td>{r.board.closing.map(q=>book(q.book)+' '+pct(q.changePct)).join(' · ')||'—'}</td></tr>)}</tbody></table></div></details>}
    <h3>Aporte predictivo por casa</h3>
    <small>En cada fila se comparan las mismas selecciones con y sin la casa indicada. Una diferencia negativa indica menor error al incluirla. Las muestras pueden variar entre filas.</small>
    <div className="pm-scroll"><table><thead><tr><th>Comparación</th><th>Pares</th><th>Partidos</th><th>Brier con</th><th>Brier sin</th><th>Diferencia</th></tr></thead>
    <tbody>{study.impact.map(r=><tr key={r.book}><td>{book(r.book)}</td><td>{r.n}</td><td>{r.events}</td><td>{num(r.full,4)}</td><td>{num(r.without,4)}</td><td>{num(r.delta,4)}</td></tr>)}</tbody></table></div>
    {!study.impact[0].n&&<p className="pm-note">Aún faltan pares publicados antes del inicio con resultado verificado.</p>}
    <small>{study.excluded} pronósticos fuera del cálculo o sin comprobante de publicación · {study.invalid} registros inconsistentes</small>
    <p>Calidad por selección · 20 puntos por cada control de evidencia. El puntaje mide documentación y no representa la probabilidad de acertar.</p>
  </div>;
}
function EvidenceScore({value}) {
  const labels={identity:'Identidad con IDs',fresh:'Datos recientes',confirmed:'Precio confirmado',original:'Momio original',opposite:'Lado contrario'};
  return <details><summary>{value.score} / 100</summary>{Object.entries(value.checks).map(([k,v])=><div key={k}>{v?'✓':'—'} {labels[k]}</div>)}</details>;
}
function Quality({q}) {
  return <div className="pm-box">
    <div className="pm-head"><h3>Calidad de datos</h3><small>Global · {date(q.asOf)} CDMX</small></div>
    <div className="pm-grid">
      <Metric title="Momio original verificado" value={q.exact+' / '+q.decisions} note={q.legacyVerified+' corroboradas solo en decimal'}/>
      <Metric title="Resultados verificados" value={q.finals+' / '+q.started} note={q.startedEvents+' partidos iniciados · '+q.upcoming+' decisiones por iniciar'}/>
      <Metric title="Cierres observados" value={q.closingObserved+' / '+q.started} note={q.lineMoved+' con cambio de línea · '+q.comparableClv+' con CLV'}/>
      <Metric title="Decisiones evaluables" value={q.evaluated+' / '+q.started} note={q.reconciled+' con horario conciliado fuera de A/B'}/>
    </div>
    {Object.keys(q.priceIssues).length>0&&<div className="pm-controls">Cuotas excluidas
      {Object.entries(q.priceIssues).map(([k,n])=><small key={k}>{label(k)} · {n}</small>)}</div>}
    {q.sources.length>0&&<div className="pm-scroll"><table>
      <thead><tr><th>Fuente de cuota</th><th>Deporte</th><th>Corroboradas</th><th>Edad al decidir · p95</th><th>Confirmación · p95</th></tr></thead>
      <tbody>{q.sources.map((g,i)=><tr key={i}><td>{g.source?.toUpperCase() || '—'} · {g.provider || '—'}</td>
        <td>{label(g.sport)}</td><td>{g.verified} / {g.decisions}</td>
        <td>{num(g.ageAtDecision.p95Seconds,2,' s')} · n={g.ageAtDecision.n}</td>
        <td>{num(g.confirmationLag.p95Seconds,2,' s')} · n={g.confirmationLag.n}</td></tr>)}</tbody>
    </table></div>}
    <small>El percentil 95 indica el tiempo que cubre al menos el 95 % de las lecturas. La edad se mide desde la descarga. Los filtros de arriba solo afectan los paneles de predicciones.</small>
    {q.contextRequests&&Object.keys(q.contextRequests).length>0&&<div className="pm-controls">Último escaneo
      {Object.entries(q.contextRequests).map(([k,s])=><small key={k}>{label(k)} · {s.responses}/{s.requests} respuestas · {s.failed} fallidas</small>)}</div>}
    {!!q.missingBoards&&<p className="pm-note">Faltan {q.missingBoards} calendarios de fútbol en el último escaneo.</p>}
  </div>;
}
function Comparison({rows}) {
  const c=compare(rows);
  return <div className="pm-box">
    <div className="pm-head"><h3>Comparativa A/B</h3><small>{spec.id} · 16 dic 2026 – 31 ene 2027 UTC</small></div>
    <p>A usa la probabilidad calibrada. B promedia A y el mercado sin margen. Ambos se fijan antes del partido.</p>
    <div className="pm-controls">
      <small>{c.candidates} candidatos nuevos</small><small>{c.predictions} pronósticos B</small>
      <small>{c.abstentions} abstenciones</small><small>{c.n} pares evaluados · {c.events} partidos</small>
      <small>Cobertura {pct(c.coveragePct)}</small>
    </div>
    <div className="pm-grid">
      {['A','B','market'].map(k=><Metric key={k} title={'Brier '+(k==='market'?'mercado':k)}
        value={num(c[k],4)} note={'Brecha '+num(c.gapPp[k],1,' pp')}/>)}
      <Metric title="Diferencia B − A" value={num(c.delta,4)}
        note={c.interval?'IC 95% ['+c.interval.map(v=>num(v,4)).join(', ')+']':'Intervalo desde 2 partidos'}/>
    </div>
    {!c.n && <p className="pm-note">Sin evidencia comparativa. Solo cuentan pares publicados antes del inicio con marcador verificado.</p>}
    <div className="pm-controls">{Object.entries(c.reasons).map(([reason,n])=><small key={reason}>{label(reason)} · {n}</small>)}</div>
    <small>Una diferencia negativa indica menor error de B en la muestra. El análisis es descriptivo y agrupa las selecciones de cada partido. El modelo oficial sigue sin cambios por este ensayo.</small>
  </div>;
}
const windows={first:'Más de 90 min y hasta 24 h',T90:'Más de 30 y hasta 90 min',T30:'Más de 10 y hasta 30 min',T10:'Últimos 10 min'};
const modelNames={base:'Base',defense:'Defensivo',marketProbability:'Mercado sin margen'};
const directions={model_lower:'Menor error del modelo',market_lower:'Menor error del mercado',
  unstable:'Cambia al retirar una fecha',one_day:'Una sola fecha'};
function segment(key) {
  const [sport,market,window]=key.split('/');
  const side=market==='total'?'más':market==='moneyline'?'local gana':'local cubre';
  return label(sport)+' · '+label(market)+' ('+side+') · '+windows[window];
}
function MarketDiagnostics({history}) {
  const [selected,setSelected]=useState('');
  const [model,setModel]=useState('base');
  const groups=history?.groups?.filter(g=>g.bins && g.comparisons)??[];
  const group=groups.find(g=>g.key===selected)??groups[0];
  if (!group) return <p>Calibración por mercado pendiente de pares verificados.</p>;
  const reference=group.brier.marketProbability;
  const field=group.bins[model]?model:'base';
  const omitted=Object.entries(history.excluded).map(([key,n])=>label(key)+' '+n).join(' · ');
  return <section className="pm-box pm-diagnostics">
    <div className="pm-head"><h3>Calibración por mercado</h3><small>Experimental · pre-v1 · filtros independientes</small></div>
    <div className="pm-controls">
      <select aria-label="Deporte, mercado y ventana" value={group.key} onChange={e=>setSelected(e.target.value)}>
        {groups.map(g=><option key={g.key} value={g.key}>{segment(g.key)}</option>)}
      </select>
      <select aria-label="Modelo de calibración" value={field} onChange={e=>setModel(e.target.value)}>
        {Object.keys(group.bins).map(k=><option key={k} value={k}>{modelNames[k]}</option>)}
      </select>
    </div>
    <p>{group.events} partidos · {group.comparisons.base.dates} fechas CDMX · Brier del mercado sin margen {num(reference,4)}. Un error menor es mejor.</p>
    <div className="pm-scroll"><table><thead><tr><th>Modelo</th><th>Brier</th><th>Diferencia vs. mercado</th><th>Sin una fecha</th><th>Lectura descriptiva</th></tr></thead>
      <tbody>{Object.entries(group.comparisons).map(([k,c])=><tr key={k}><td>{modelNames[k]}</td><td>{num(group.brier[k],4)}</td>
        <td>{num(c.delta,4)}</td><td>{c.withoutDay?.map(v=>num(v,4)).join(' a ')??'—'}</td><td>{directions[c.direction]}</td></tr>)}</tbody>
    </table></div>
    <small>Restamos el Brier del mercado al del modelo en los mismos partidos. El rango repite el cálculo quitando una fecha cada vez. Una diferencia negativa favorece al modelo en esta muestra.</small>
    <div className="pm-scroll"><table><thead><tr><th>Probabilidad · {modelNames[field]}</th><th>Partidos</th><th>Media estimada</th><th>Ocurrió</th><th>Frecuencia</th><th>Intervalo 95 %</th><th>Brecha</th></tr></thead>
      <tbody>{group.bins[field].map(b=><tr key={b.low}><td>{b.low} a {b.low===90?'100':'<'+(b.low+10)} %</td><td>{b.events}</td>
        <td>{pct(b.predicted*100)}</td><td>{b.hits}</td><td>{pct(b.observed*100)}</td><td>{b.wilson95.map(v=>pct(100*v)).join(' a ')}</td><td>{num(b.gap*100,1,' pp')}</td></tr>)}</tbody>
    </table></div>
    <small>Brecha positiva indica sobreestimación. El intervalo de Wilson orienta sobre la incertidumbre de la frecuencia. Los mercados y las ventanas pueden compartir eventos. Evita sumar sus muestras.</small>
    <p>{history.rows} registros antes de filtros en todo el estudio. Exclusiones globales · {omitted||'ninguna'}. Sin ajustes automáticos ni estimaciones de rentabilidad.</p>
  </section>;
}

function Lab({analysis}) {
  if (!analysis?.audit) return null;
  const groups=analysis.history?.lab?.groups??[];
  return <section className="pm-box pm-lab">
    <h3>Auditoría experimental</h3>
    {analysis.coverage?.continuity && <details><summary>Cobertura de la agenda · {analysis.coverage.day} CDMX</summary>
      <p>{analysis.coverage.continuity.observed} de {analysis.coverage.continuity.expected} ventanas con al menos un mercado observado · {analysis.coverage.continuity.missing} sin observación.</p>
      {Object.entries(analysis.coverage.coverage).map(([w,v])=><p key={w}>{windows[w]??w} · {v.observed} de {v.observed+v.absent}</p>)}
      <small>Día anterior al corte. Una ausencia puede deberse a un cambio de horario, a la fuente o a la frecuencia de revisión.</small>
    </details>}
    {analysis.history?.sensitivity && <details>
      <summary>¿Cuánto depende la ventaja de la estimación del modelo?</summary>
      <p>Comparamos la base, el punto medio entre base y mercado, y el mercado sin margen. Menor error Brier es mejor. Solo cuentan lecturas nuevas con precio original, publicación previa y final verificados.</p>
      <p>Evaluamos el lado local o «más» en totales. La ventaja es frágil si desaparece al reducir a la mitad la diferencia con el mercado. Que persista en la simulación no garantiza un acierto.</p>
      {!analysis.history.sensitivity.groups.length && <p>Pendiente de los primeros resultados del experimento.</p>}
      {analysis.history.sensitivity.groups.map(g=><div key={g.key}>
        <h4>{segment(g.key)} · {g.excluded} pruebas inválidas</h4>
        <div className="pm-scroll"><table><thead><tr><th>Margen al precio original</th><th>Pares</th><th>Fechas</th><th>Base</th><th>Punto medio</th><th>Mercado</th></tr></thead>
          <tbody>{g.buckets.map(b=><tr key={b.category}>
            <td>{{below:'Sin ventaja',fragile:'Frágil',retained:'Persiste al ajustar'}[b.category]}</td>
            <td>{b.n}</td><td>{b.days}</td><td>{num(b.base,4)}</td><td>{num(b.midpoint,4)}</td><td>{num(b.market,4)}</td>
          </tr>)}</tbody></table></div>
      </div>)}
    </details>}
    {analysis.history?.specialists && <details><summary>Calibración por liga, mercado y ventana</summary>
      <p>Se requieren 50 partidos previos en siete fechas por segmento. El error Brier se compara sobre los mismos partidos nuevos. Menor es mejor.</p>
      <div className="pm-scroll"><table><thead><tr><th>Segmento</th><th>Histórico</th><th>Fechas</th><th>Pares nuevos</th><th>Calibrado</th><th>Base</th><th>Mercado</th><th>Abstenciones</th><th>Excluidos</th></tr></thead>
        <tbody>{analysis.history.specialists.groups.map(g=><tr key={g.key}><td>{segment(g.key)}</td><td>{g.history}</td><td>{g.days}</td><td>{g.n}</td>
          <td>{num(g.brier,4)}</td><td>{num(g.base,4)}</td><td>{num(g.market,4)}</td><td>{g.abstained}</td><td>{g.excluded}</td></tr>)}</tbody></table></div>
    </details>}
    <details><summary>Decisiones y última cuota previa · {analysis.audit.length} grupos</summary>
      <p>Se exige publicación previa comprobada. Solo se compara la misma casa y línea. El CLV mide el precio obtenido frente al último observado antes del inicio. Una buena cuota puede perder.</p>
      <div className="pm-scroll"><table><thead><tr><th>Grupo</th><th>Eventos</th><th>Aciertos / resueltas</th><th>Pendientes o excluidas</th>
        <th>Sin prueba de publicación</th><th>Con CLV</th><th>CLV medio</th><th>CLV positivo y fallo</th><th>CLV negativo y acierto</th></tr></thead>
        <tbody>{analysis.audit.map(g=><tr key={g.segment}><td>{g.segment.split('/').map(label).join(' · ')}</td>
          <td>{g.events}</td><td>{g.won} / {g.settled}</td><td>{g.pendingOrExcluded}</td><td>{g.unpublished}</td><td>{g.comparable}</td>
          <td>{pct(g.meanClv)}</td><td>{g.positiveLost}</td><td>{g.negativeWon}</td></tr>)}</tbody></table></div>
    </details>
    <details><summary>Comparación prospectiva de modelos</summary>
      <p>A · Base. B · Defensivo. C · Mercado sin margen. D · Mezcla ajustada con partidos anteriores. E · D con filtros de abstención.</p>
      <p>Menor error Brier es mejor. Compara cada fila con su base y mercado sobre los mismos eventos. Los grupos son independientes de los filtros del panel.</p>
      {!groups.length && <p>Sin resultados verificados para la nueva comparación. No se reconstruyen pronósticos pasados.</p>}
      {groups.map(g=><div key={g.segment}><h4>{segment(g.segment)} · {g.events} eventos · {g.excluded} excluidos</h4>
        <div className="pm-scroll"><table><thead><tr><th>Modelo</th><th>Pares</th><th>Brier</th><th>Base</th><th>Mercado</th></tr></thead>
          <tbody>{g.models.map(m=><tr key={m.model}><td>{m.model}</td><td>{m.n}</td><td>{num(m.brier,4)}</td><td>{num(m.base,4)}</td><td>{num(m.market,4)}</td></tr>)}</tbody></table></div>
      </div>)}
    </details>
  </section>;
}

export default function Performance(){
  const [data,setData]=useState(null);
  const [mode,setMode]=useState('shadow');
  const [filters,setFilters]=useState({});
  const [page,setPage]=useState(0);
  useEffect(()=>{
    const c=new AbortController();
    fetch('/performance.json',{cache:'no-store',signal:c.signal}).then(r=>r.json()).then(d=>{
      if(!Array.isArray(d.shadow)||!Array.isArray(d.official)) throw Error();
      setData(d);
    }).catch(()=>{if(!c.signal.aborted)setData(false)});
    return ()=>c.abort();
  },[]);
  useEffect(()=>{if(data&&window.location.hash==="#inteligencia")document.getElementById("inteligencia")?.scrollIntoView()},[data]);
  if(!data)return <p role="status">{data===null?'Cargando observaciones…':'Informe no disponible. Vuelve a abrir la pestaña para reintentar.'}</p>;
  const shadow=mode==='shadow', all=data[mode], h=data.health;
  const rows=all.filter(r=>Object.entries(filters).every(([k,v])=>!v||r[k]===v)).sort((a,b)=>Date.parse(b.start)-Date.parse(a.start));
  const s=summarize(rows);
  const key=shadow?'decision':'sport';
  const keys=shadow?['approved','rejected']:unique(rows,key);
  const fields={reason:'Estado',sport:'Deportes',market:'Mercados',...(shadow?{decision:'Decisiones',veto:'Motivos de descarte',experiment:'Experimento'}:{})};
  return <section className="pm" id="inteligencia">
    <div className="pm-head"><div><small>ANÁLISIS DE PREDICCIONES</small><h2>Inteligencia</h2></div>
      <div className="pm-switch">{['shadow','official'].map(m=><button key={m} aria-pressed={mode===m} onClick={()=>{setMode(m);setFilters({});setPage(0)}}>{m==='shadow'?'Experimental':'Registro oficial'} · {data[m].length}</button>)}</div>
    </div>
    <p>{shadow?'Seguimiento previo al partido, sin envíos a Telegram ni apuestas registradas.':'Auditoría del histórico. Solo se evalúan alertas originales con precio corroborado y resultado verificado.'}</p>
    {shadow && <MarketDiagnostics history={data.analysis?.history}/>}
    {shadow && <Lab analysis={data.analysis}/>}
    <div className="pm-head"><div className="pm-controls">{Object.entries(fields).map(([k,title])=><select key={k} aria-label={title} value={filters[k]||''} onChange={e=>{setFilters({...filters,[k]:e.target.value});setPage(0)}}>
      <option value="">{title} · Todo</option>{unique(all,k).map(v=><option key={v} value={v}>{label(v)}</option>)}</select>)}
      <button onClick={()=>{setFilters({});setPage(0)}}>Limpiar</button></div><small>{rows.length} de {all.length} registros</small></div>
    <div className="pm-grid">
      <Metric title="Cuotas corroboradas" value={s.verified+' / '+s.total} note={s.pending+' pendientes de resultado'}/>
      <Metric title="Aciertos" value={pct(s.rate)} note={s.wins+' de '+s.n+' decisiones'}/>
      <Metric title="Brier" value={num(s.brier,3)} note="Menor es mejor"/>
      <Metric title="CLV medio" value={pct(s.clv)} note={s.clvN+' precios previos al inicio'}/>
      {!shadow&&<Metric title="ROI registrado" value={pct(s.roi)} note={s.roiN+' con monto comprobable'}/>}
    </div>
    {!s.n&&<p className="pm-note">{!rows.length?'Sin coincidencias. Limpia los filtros para ver la muestra completa.':'Sin resultados evaluables. El guion indica que faltan datos.'}</p>}
    <div className="pm-box"><h3>Calibración por {shadow?'decisión':'deporte'}</h3>
    <div className="pm-scroll"><table><thead><tr>{['Grupo','Registros','Evaluados','Prob. media','Acierto','Brecha','Brier'].map(t=><th key={t}>{t}</th>)}</tr></thead>
      <tbody>{keys.map(v=>{const g=summarize(rows.filter(r=>r[key]===v));return <tr key={v}><td>{label(v)}</td><td>{g.total}</td><td>{g.n}</td><td>{pct(g.expected)}</td><td>{pct(g.rate)}</td><td>{num(g.gap,1,' pp')}</td><td>{num(g.brier,3)}</td></tr>})}</tbody></table></div>
      <small>Una brecha positiva indica que la probabilidad media supera la frecuencia de aciertos. Se excluyen reembolsos.</small>
    </div>
    <div className="pm-box"><div className="pm-head"><h3>Brier frente al mercado</h3><small>{s.paired} selecciones · {s.events} partidos</small></div>
      <div className="pm-grid">{[['Original',s.raw],['Calibrado',s.calibrated],['Mercado sin margen',s.market]].map(([t,v])=><Metric key={t} title={t} value={num(v,3)}/>)}</div>
      <small>Se comparan los mismos totales y hándicaps de media unidad con ambas cuotas observadas. Varias selecciones del mismo partido pueden estar correlacionadas.</small>
    </div>
    {shadow&&<Comparison rows={rows}/>}
    {shadow&&data.study&&<Study study={data.study} rows={all}/>}
    {shadow&&data.quality&&<Quality q={data.quality}/>}
    <div className="pm-box"><h3>Registro de decisiones</h3>
      <div className="pm-controls">{unique(rows,'reason').map(v=><small key={v}>{label(v)} · {rows.filter(r=>r.reason===v).length}</small>)}</div>
      <div className="pm-scroll"><table><thead><tr>{['Inicio CDMX','Partido','Selección','Prob.','Cuota',...(shadow?['Calidad']:[]),'Decisión','Estado'].map(t=><th key={t}>{t}</th>)}</tr></thead>
      <tbody>{rows.slice(page*10,page*10+10).map((r,i)=><tr key={i}><td>{date(r.start)}</td><td>{label(r.sport)} · {r.game}</td><td>{r.pick}</td><td>{pct(r.prob)}</td><td>{r.priceVerified?num(r.odds,2):'—'}</td>{shadow&&<td>{r.quality?<EvidenceScore value={r.quality}/>:'—'}</td>}<td>{label(r.veto||r.decision)}</td><td>{label(r.reason||r.result)}{r.reconciledKickoff&&<small> · Inicio ESPN {date(r.reconciledKickoff)} CDMX</small>}</td></tr>)}</tbody></table></div>
      {rows.length>10&&<div className="pm-head"><button disabled={!page} onClick={()=>setPage(page-1)}>Anterior</button>{page+1} / {Math.ceil(rows.length/10)}<button disabled={(page+1)*10>=rows.length} onClick={()=>setPage(page+1)}>Siguiente</button></div>}
    </div>
    {h&&<div className="pm-box"><div className="pm-head"><h3>Cobertura del último escaneo global</h3><small>{date(h.observedAt)} CDMX</small></div>
    <div className="pm-grid">{Object.entries(h.coverage).map(([k,c])=><Metric key={k} title={label(k)} value={c.schedule===null?'Error':c.eligible+' / '+c.upcoming} note="Partidos aptos / próximos"/>)}</div>
    {h.xg?.status!=='available'&&<p className="pm-note">Fútbol sin xG utilizable en este escaneo.</p>}
    {data.accumulation&&<p>Historial de xG del {date(data.accumulation.at)} CDMX · {data.accumulation.events} partidos · {data.accumulation.ready} de {data.accumulation.teams} equipos con al menos tres observaciones. {data.accumulation.cornersOnly!=null&&<>Otros {data.accumulation.cornersOnly} equipos solo tienen córners. </>}La publicación requiere cubrir la mitad de los equipos de la jornada.</p>}
    {h.scheduleWarnings?.map(w=><p key={w}>{w}</p>)}</div>}
  </section>;
}
