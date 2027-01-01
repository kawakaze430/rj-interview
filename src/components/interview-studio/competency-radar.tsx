interface Axis { skill:string; score:number|null; max:number; bar:number }
export function CompetencyRadar({axes}:{axes:Axis[]}) {
  if(axes.length<3) return <p>At least three competencies are needed for a radar.</p>;
  const point=(i:number,r:number)=>{
    const a=i*2*Math.PI/axes.length-Math.PI/2;
    return [150+105*r*Math.cos(a),150+105*r*Math.sin(a)].map(v=>Number(v.toFixed(3)));
  };
  const polygon=(ratio:(s:Axis)=>number)=>axes.map((s,i)=>point(i,ratio(s)).join(",")).join(" ");
  return <figure className="my-3">
    <figcaption>Competency radar · observed scores in teal and target bars in dashed amber</figcaption>
    <svg viewBox="0 0 300 300" className="mx-auto max-h-80 w-full" role="img" aria-label="Evidence and target as a fraction of each skill scale">
      {[0.25,0.5,0.75,1].map(r=><polygon key={r} points={polygon(()=>r)} fill="none" stroke="currentColor" opacity=".22"/>)}
      {axes.map((s,i)=>{
        const [x,y]=point(i,1),[tx,ty]=point(i,1.16);
        return <g key={s.skill}><title>{s.skill}</title>
          <line x1="150" y1="150" x2={x} y2={y} stroke="currentColor" opacity=".25"/>
          <text x={tx} y={ty} fontSize="11" textAnchor="middle" fill="currentColor">{i+1}</text>
        </g>;
      })}
      <polygon points={polygon(s=>s.bar/s.max)} stroke="#b45309" strokeDasharray="4 3" strokeWidth="2" fill="none"/>
      {axes.every(s=>s.score!=null) && <polygon points={polygon(s=>Number(s.score)/s.max)}
        stroke="#0d9488" strokeWidth="2" fill="#0d9488" fillOpacity=".16"/>}
      {axes.map((s,i)=>s.score==null ? null : <circle key={s.skill}
        cx={point(i,s.score/s.max)[0]} cy={point(i,s.score/s.max)[1]} r="3" fill="#0d9488"/>)}
    </svg>
    {axes.some(s=>s.score==null) && <p>Incomplete evidence. Missing scores have no plotted point.</p>}
  </figure>;
}
