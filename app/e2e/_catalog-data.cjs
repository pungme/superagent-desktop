// Made-up entries in exactly the shape version 1 of our own apps stored them; days are relative to today.
const d=n=>{const x=new Date();x.setDate(x.getDate()-n);return x.getFullYear()+'-'+String(x.getMonth()+1).padStart(2,'0')+'-'+String(x.getDate()).padStart(2,'0')}
const runs=(...a)=>a.flatMap(([from,to])=>Array.from({length:from-to+1},(_,i)=>d(from-i)))
const bday=(n,y)=>{const x=new Date();x.setDate(x.getDate()+n);return y+'-'+String(x.getMonth()+1).padStart(2,'0')+'-'+String(x.getDate()).padStart(2,'0')}
const w=(name,sets,reps,weight,n,unit='kg')=>({name,sets,reps,weight,unit,date:d(n)})
module.exports={
 habits:{habits:[
  {name:'Walk before work',done:runs([60,40],[37,20],[18,1],[0,0])},
  {name:'Read ten pages',done:runs([27,24],[21,15],[12,9],[6,1])},
  {name:'Stretch',done:runs([26,25],[22,20],[15,14],[8,8],[4,3],[0,0])},
  {name:'Call someone I like',done:runs([25,25],[18,18],[11,11],[3,3])}]},
 freezer:{items:[
  ['Chili','meal','top','3 portions',82,-8],['Salmon','fish','middle','2 fillets',80,-10],['Sourdough','bread','top','half a loaf',40,-50],
  ['Peas','veg','bottom','1 bag',60,-240],['Raspberries','fruit','bottom','500 g',120,-180],['Chicken thighs','poultry','middle','6',30,-240],
  ['Minestrone','meal','top','2 portions',95,3],['Bacon','sausage','middle','1 pack',35,-25],['Vanilla ice cream','ice','','',20,-40]]
  .map(([name,kind,drawer,qty,f,b],i)=>({id:'x'+i,name,kind,drawer,qty,frozen:d(f),best:d(b)}))},
 'reading-list':{books:[
  ['Piranesi','Susanna Clarke','now',''],['The Dispossessed','Ursula K. Le Guin','now',''],['Middlemarch','George Eliot','next',''],['The Overstory','Richard Powers','next',''],['A Wizard of Earthsea','Ursula K. Le Guin','next',''],['Stoner','John Williams','next',''],['If on a winter’s night a traveler','Italo Calvino','next',''],['Beloved','Toni Morrison','next',''],
  ['The Left Hand of Darkness','Ursula K. Le Guin','done',d(20)],['Austerlitz','W. G. Sebald','done',d(55)],['Invisible Cities','Italo Calvino','done',d(90)],['Giovanni’s Room','James Baldwin','done',d(140)],['Emma','Jane Austen','done',d(210)],['Dune','Frank Herbert','done',d(500)]]
  .map(([title,author,state,finished])=>({title,author,state,finished}))},
 'workout-log':{unit:'kg',log:[
  w('Squat',3,5,70,28),w('Squat',3,5,75,21),w('Squat',3,5,77.5,14),w('Squat',3,5,82.5,7),w('Bench press',3,8,50,26),w('Bench press',3,8,52.5,19),w('Bench press',3,8,52.5,12),w('Bench press',4,6,57.5,5),
  w('Deadlift',1,5,100,20),w('Deadlift',1,5,105,13),w('Deadlift',1,5,110,5),w('Pull-up',3,6,'',19),w('Pull-up',3,7,'',12),w('Pull-up',3,8,'',5),w('Squat',3,5,85,0)]},
 birthdays:{people:[
  {name:'Noor',date:bday(12,1992),known:true},{name:'Grandma Ilse',date:bday(47,1941),known:true},{name:'Sam',date:bday(47,1990),known:false},{name:'Alex',date:bday(100,1988),known:true},{name:'Mira',date:bday(163,2019),known:true},{name:'Tomás',date:bday(214,1985),known:true},{name:'Dad',date:bday(250,1958),known:true},{name:'Jo',date:bday(305,1995),known:false}]}
}
