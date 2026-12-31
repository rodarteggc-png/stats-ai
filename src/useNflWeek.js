import { useEffect, useRef, useState } from 'react';

export function useNflWeek(active) {
  const [week, setWeek] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(Date.now);
  const current = useRef(null);
  const selected = useRef(null);

  async function load(number, { force = false } = {}) {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    selected.current = number;
    setWeek(number);
    setData(null);
    setError('');
    setLoading(true);
    const params = new URLSearchParams();
    if (number) params.set('week', number);
    if (force) params.set('force', '1');
    const timeout = setTimeout(() => controller.abort(), 22000);
    try {
      const response = await fetch('/api/nfl-week' + (params.toString() ? '?' + params : ''), {
        signal: controller.signal, cache: 'no-store'
      });
      const result = await response.json();
      if (current.current !== controller) return;
      if (!response.ok || !Array.isArray(result.games) || (number && result.weekNumber !== number)) {
        setError(result.error || 'No se pudo confirmar la semana elegida.');
        return;
      }
      setNow(Date.now());
      setData(result);
      setWeek(result.weekNumber);
    } catch {
      if (current.current === controller) setError(controller.signal.aborted
        ? 'Se agotó el tiempo de espera. Intenta cargar la semana otra vez.'
        : 'No se pudo consultar el calendario. Revisa tu conexión.');
    } finally {
      clearTimeout(timeout);
      if (current.current === controller) setLoading(false);
    }
  }

  useEffect(() => {
    if (!active) return;
    const start = setTimeout(() => load(selected.current), 0);
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 15000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearTimeout(start);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      current.current?.abort();
      current.current = null;
    };
  }, [active]);
  return { week, data, error, loading, load, now };
}
