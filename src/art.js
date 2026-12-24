/* The drawings in the app: faces, icons, and the lines that join the steps. The Agent harness draws its
   agents and its flow the same way. Bodies and icons are drawn once, in a sprite at the top of the page,
   and used from there by name.

   On your own screen the yellow face is always you, and everyone else gets one of the others. The eyes say
   how the round goes: they look around while someone is still thinking, are shut once that person has
   sealed, and smile when the discussion helped. A face never stands next to an opened answer, because
   nobody may be able to tell whose it is. */
import { ICONS } from './icons.js';

const at=(n,r,turn=0)=>Array.from({length:n},(_,i)=>{const a=((i+turn)/n)*2*Math.PI;return [24+r*Math.sin(a),24-r*Math.cos(a)].map(x=>Number(x.toFixed(1)))});
/** A body of petals around a middle. */
const petals=(n,r,size,turn=0)=>`<circle cx="24" cy="24" r="${r+1}"/>${at(n,r,turn).map(([x,y])=>`<circle cx="${x}" cy="${y}" r="${size}"/>`).join('')}`;
/** A body with corners, rounded by its outline. */
const corners=(points,round)=>`<path d="M${points.map(p=>p.join(' ')).join('L')}z" stroke-width="${round}" stroke-linejoin="round"/>`;
const star=at(5,17).flatMap((p,i)=>[p,at(5,11.5,.5)[i]]);

/* Colour, body, and where the eyes are: how far from the middle, how low, how big. */
const BODIES=[
 ['#e9fb33','<circle cx="24" cy="24" r="21"/>',6.8,22,6.2],
 ['#7fb0ff','<rect x="4" y="4" width="40" height="40" rx="13"/>',7.2,20,6],
 ['#ff8fe4',petals(8,13.5,7.6),6.4,23,5.8],
 ['#6ff08f',corners([[24,10],[40,37],[8,37]],11),5.8,29,5.4],
 ['#ff9a5c',corners(at(6,16),10),6.6,22,5.9],
 ['#bfa6ff','<rect x="2.5" y="9" width="43" height="30" rx="15"/>',8.4,23,6.2],
 ['#4fe3d2',petals(12,16,5.4),6.6,24,6],
 ['#ff8080','<path d="M5 41V24a19 19 0 0 1 38 0v17a3.5 3.5 0 0 1-3.5 3.5h-31A3.5 3.5 0 0 1 5 41z"/>',6.8,24,6.4],
 ['#b9ee3e','<rect x="8.5" y="8.5" width="31" height="31" rx="8" transform="rotate(45 24 24)"/>',6.2,23,5.6],
 ['#ffcb3d',petals(4,13,10.5,.5),6.8,24,6],
 ['#74d2ff',corners(at(5,16.5),10),6.4,22,5.8],
 ['#f07bff',corners(star,9),5.8,23,5.4]
];
/** The face that is always you. */
export const YOU=0;

/** The bodies and the icons, to be used by name. */
export function sprite(){
 const icons=Object.entries(ICONS).map(([id,lines])=>`<symbol id="i-${id}" viewBox="0 0 24 24">${lines}</symbol>`);
 const bodies=BODIES.map(([colour,body],i)=>`<symbol id="f-${i}" viewBox="0 0 48 48"><g fill="${colour}" stroke="${colour}" stroke-width="0">${body}</g></symbol>`);
 return icons.concat(bodies).join('');
}

export const icon=name=>`<svg class="i i-${name}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
/** An icon on its colour: you, team (the room), live (one voice), good or bad. done: with a tick. */
export const tile=(pic,tone='',done=false)=>`<span class="tile ${tone}">${icon(pic)}${done?`<span class="tick">${icon('check')}</span>`:''}</span>`;

const eyes=(dx,y,r,look)=>{
 const n=x=>Number(x.toFixed(1)),both=f=>f(24-dx)+f(24+dx);
 return `<g class="open"><g fill="#fff">${both(x=>`<circle cx="${n(x)}" cy="${y}" r="${r}"/>`)}</g><g class="pupils" fill="#0b0b0f" style="--x:${look}px">${both(x=>`<circle cx="${n(x)}" cy="${y}" r="${n(r*.52)}"/>`)}</g></g>`
 +`<g class="lids">${both(x=>`<path class="shut" d="M${n(x-r*.8)} ${y}q${n(r*.8)} ${n(r*.7)} ${n(r*1.6)} 0"/><path class="glad" d="M${n(x-r*.8)} ${y+2}q${n(r*.8)} ${n(-r)} ${n(r*1.6)} 0"/>`)}</g>`;
};
/** One face. mood: busy, sealed, happy or nothing. look: which way it looks, left (-) or right (+). */
export function face(k,mood='',look=0){
 const [,,dx,y,r]=BODIES[k%BODIES.length];
 return `<svg class="face ${mood}" viewBox="0 0 48 48" aria-hidden="true"><use href="#f-${k%BODIES.length}"/>${eyes(dx,y,r,look)}</svg>`;
}
/** Faces side by side, who look at each other. list: [face, mood] each. Of many, a few and how many more. */
export function crew(list,most=6){
 const shown=list.length>most?list.slice(0,most-1):list,mid=(shown.length-1)/2;
 return `<span class="crew" aria-hidden="true">${shown.map(([k,mood],i)=>face(k,mood,i<mid?1.8:i>mid?-1.8:0)).join('')}${list.length>shown.length?`<span class="more">+${list.length-shown.length}</span>`:''}</span>`;
}
/** Which face everyone has on this screen. people: their ids in the order they joined, so that a face stays
    with its person. Up to eleven others all look different. */
export function castOf(people,you){
 const cast={},taken=new Set(),others=BODIES.length-1;
 for(const id of people){
  if(id===you){cast[id]=YOU;continue}
  let k=[...String(id)].reduce((s,c)=>(s*31+c.charCodeAt(0))%9973,7)%others;
  for(let i=0;i<others&&taken.has(k);i++)k=(k+1)%others;
  taken.add(k);cast[id]=k+1;
 }
 return cast;
}

/** The line from the step before: down to every second one, and up again. */
export const wire=(i,later)=>{
 const down=i%2;
 return `<svg class="wire ${down?'down':'up'} ${later?'later':''}" viewBox="0 0 32 24" aria-hidden="true"><path d="${down?'M0 0h6a10 10 0 0 1 10 10v4a10 10 0 0 0 10 10h6':'M0 24h6a10 10 0 0 0 10-10v-4a10 10 0 0 1 10-10h6'}"/><circle cx="0" cy="${down?0:24}" r="4"/><circle cx="32" cy="${down?24:0}" r="4"/></svg>`;
};
