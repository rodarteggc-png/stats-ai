import board from '../public/parlays.json' with {type:'json'};
import {liveBoard} from './_lib/parlayLines.js';

export default async function handler(req,res) {
  if (req.method!=='GET') return res.status(405).end();
  res.setHeader('Cache-Control','public, max-age=0, s-maxage=45, must-revalidate');
  return res.status(200).json(await liveBoard(board));
}
