// A simultaneous first Elo period. No entry sees ratings changed by the
// previous pairing. A mirrored pair is one observation with score in [0,1].
const K=32
const delta=(a,b,score)=>K*(score-1/(1+10**((b-a)/400)))
export function updateElo(a,b,score){
  const change=delta(a.elo,b.elo,score)
  a.elo+=change;b.elo-=change
}

export function batchElo(standings,pairs){
  const index=new Map(standings.map(row=>[row.sha256,{row,blocks:new Map()}]))
  for(const {versions,map,seed,wins,draws} of pairs){
    const block=map+'/'+seed
    for(const [side,id] of versions.entries()){
      const {row,blocks}=index.get(id)
      row.elo+=delta(1500,1500,(wins[side]+.5*draws)/2)
      blocks.set(block,(blocks.get(block)??0)+1)
    }
  }
  // Hoeffding for independent map/seed blocks. Weight repeated openings
  // together, even against different opponents. Conservative for small fields.
  for(const {row,blocks} of index.values()){
    const sumSquares=[...blocks.values()].reduce((s,w)=>s+w*w,0)
    row.openings=blocks.size
    row.eloPlusMinus95=Math.ceil(K*Math.sqrt(.5*Math.log(40)*sumSquares)*100)/100
    row.rating=row.elo+' ± '+row.eloPlusMinus95
  }
  standings.sort((a,b)=>b.elo-a.elo)
}
