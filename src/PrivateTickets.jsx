import {useState,useEffect} from 'react';
import {journalKey,saveQuote,gradePrivate} from './utils/privateTickets.js';
import {selection,pct,mxDay,hourMX,when} from './utils/parlays.js';

function read() {
  const rows=JSON.parse(localStorage.getItem(journalKey)??'[]');
  if (!Array.isArray(rows) || !rows.every(r=>r?.version===1 && Array.isArray(r.legs) &&
      Number.isFinite(when(r.at)) && typeof r.book==='string' && r.legs.every(l=>l?.event && l.market)))
    throw Error('No se pudo leer el registro privado.');
  return rows;
}

export function SaveQuote({ticket,games,price,onSave}) {
  const [book,setBook]=useState('');
  const [message,setMessage]=useState('');
  function save() {
    try {
      const rows=saveQuote(read(),ticket,games,book,price,Date.now());
      localStorage.setItem(journalKey,JSON.stringify(rows));
      onSave();
      setMessage('Guardado en Mis boletos de este navegador.');
    } catch (e) {setMessage(e.name==='Error'?e.message:'No se pudo guardar en este navegador.');}
  }
  return <div>
    <label className="pl-row">Casa de la cuota observada
      <input value={book} maxLength={60} autoComplete="off" onChange={e=>{setBook(e.target.value);setMessage('');}}/>
    </label>
    <p>Registra solo la cuota conjunta que ves ahora. Queda sin verificar y en este navegador.</p>
    <button type="button" onClick={save} disabled={!book.trim() || !price}>Guardar cuota y boleto</button>
    <p role="status">{message}</p>
  </div>;
}

export function PrivateTickets({revision,now}) {
  const [rows,setRows]=useState([]);
  const [grades,setGrades]=useState(null);
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    const ctrl=new AbortController();
    try {
      const saved=read();
      setRows(saved);
      if (saved.length) fetch('/api/ia?grades=1',{cache:'no-store',signal:ctrl.signal})
        .then(r=>r.ok?r.json():null).then(data=>{if (!ctrl.signal.aborted) setGrades(data?.grades??null);})
        .catch(()=>{if (!ctrl.signal.aborted) setGrades(null);});
    } catch {setNotice('Registro local no disponible.');}
    return ()=>ctrl.abort();
  },[revision]);
  const graded=rows.map(r=>({...r,...gradePrivate(r,grades,now)}));
  const copy=async()=>{
    try {
      await navigator.clipboard.writeText(JSON.stringify({source:'personal',verified:false,
        instructions:'Cuotas declaradas por el usuario. No acreditan ejecución, aprobación ni ROI. Revisar los eventos en Stats AI.',tickets:graded},null,2));
      setNotice('Copiado. Revisa el contenido antes de compartirlo con otra IA.');
    } catch {setNotice('No se pudo copiar el registro.');}
  };
  function remove(i) {
    try {
      const current=read();
      const next=current.filter(r=>r.at!==rows[i].at || r.key!==rows[i].key);
      localStorage.setItem(journalKey,JSON.stringify(next));
      setRows(next);
      setNotice('Se eliminó la copia local.');
    } catch {setNotice('No se pudo eliminar el registro.');}
  }
  return <details className="pl-comparison">
    <summary>Mis boletos · Solo este navegador ({rows.length})</summary>
    <p>Se comparan con resultados públicos del laboratorio. Guarda únicamente cuotas vistas antes del inicio. Los registros se pierden al borrar los datos del navegador.</p>
    {rows.length>0 && <button onClick={copy}>Copiar historial privado para otra IA</button>}
    <p role="status">{notice}</p>
    {graded.map((r,i)=><section key={r.at+r.key}>
      <b>{mxDay(when(r.at))} · {hourMX(when(r.at))} CDMX · {r.book} · {r.price} · {pct(r.p)}</b>
      <p>{{pending:'Sin resultado completo',won:'Todas acertadas',lost:'Combinación fallida'}[r.result]}</p>
      {r.legs.map((l,j)=><p key={j}>{l.home} vs {l.away} · {selection(l)} · {r.outcomes[j]===null?'Pendiente':r.outcomes[j]?'Acierto':'Fallo'}</p>)}
      <button onClick={()=>remove(i)}>Eliminar copia local</button>
    </section>)}
  </details>;
}
