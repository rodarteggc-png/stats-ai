export function NflPickOdds({ analysis }) {
  const { pickType, pickProbability, winner, winProbability } = analysis;
  return (
    <div className="nfl-pick-odds">
      {pickType !== 'moneyline' && <div>Cubre hándicap · <b>{pickProbability.toFixed(1)}%</b></div>}
      <div className="nfl-winner">
        {winner ? `Gana ${winner.abbr || winner.name}` : 'Sin favorito'} · <b>{winProbability.toFixed(1)}%</b>
      </div>
    </div>
  );
}

export function NflQuiniela({ games, analyses }) {
  const rows = games.map((game, i) => ({ game, analysis: analyses[i] }))
    .filter(({ analysis }) => analysis.pick)
    .sort((a, b) => b.analysis.winProbability - a.analysis.winProbability);
  if (!rows.length) return null;
  return (
    <details className="nfl-quiniela">
      <summary>Quiniela · Ganador directo ({rows.length})</summary>
      <p>Probabilidad estimada de ganar sin hándicap, de mayor a menor. Solo aparecen partidos con pronóstico vigente. El modelo no estima el empate por separado.</p>
      {rows.map(({ game, analysis }) => (
        <div className="nfl-quiniela-row" key={game.id}>
          <div>
            <small>{game.away.abbr} @ {game.home.abbr}</small>
            <strong>{analysis.winner?.name ?? 'Sin favorito'}</strong>
          </div>
          <b>{analysis.winProbability.toFixed(1)}%</b>
        </div>
      ))}
    </details>
  );
}
