/** Portable leave app. Its operations are described in app.yaml and can be called
 * through a transferred MessagePort or the same-origin production gateway. */
export const leavePage = `<section class="layout">
<article><h2>My requests</h2><output id="approved">0 days approved</output><p id="pending"></p></article>
<article><h2>Updates</h2><p role="status" data-status>Checking access…</p><button type="button" id="refresh">Refresh</button> <button type="button" data-host="approvals">Review pending actions</button></article>
</section>
<article id="new" hidden><h2>Request time off</h2>
<form id="leave">
<label>Reason<input name="title" required maxlength="100" placeholder="Annual leave"></label>
<div class="layout"><label>First day<input name="start" type="date" required></label><label>Last day<input name="end" type="date" required></label></div>
<label>Team<select name="team" required id="team"></select></label>
<p>Includes weekends. Check the dates and confirm the action in your workspace.</p>
<button type="submit">Prepare request</button></form></article>
<article><h2>Leave calendar</h2><label>Month<input id="month" type="month"></label><ul id="calendar"></ul></article>
<article><h2>History</h2><ul id="history"></ul></article>
<article id="reviews" hidden><h2>Team requests</h2><ul id="review"></ul></article>`;

export const leaveScript = `
const field=id=>document.getElementById(id);
const add=(parent,name,text)=>{
 const item=document.createElement(name);item.textContent=text;parent.append(item);return item;
};
const pendingCalls=new Map();
async function api(action,body={}){
 if(!embedded){
  const res=await fetch("/_workspace/"+action,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),redirect:"error"});
  if(!res.ok)throw Error("Unavailable");
  return (await res.json()).result;
 }
 const id=crypto.randomUUID();
 return new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>{pendingCalls.delete(id);reject(Error("Timeout"));},12000);
  pendingCalls.set(id,response=>{
   clearTimeout(timeout);pendingCalls.delete(id);
   if(response.error)reject(Error("Denied"));else resolve(response.result);
  });
  bridgePort.postMessage({type:"runtime",id,action,body});
 });
}
if(embedded)bridgePort.addEventListener("message",({data})=>{
 if(data?.type==="runtime-result")pendingCalls.get(data.id)?.(data);
});
let current=null,items=[],team=[],inFlight=false,last="",changes="";
const can=op=>current?.operations?.some(t=>t.id===op);
const ranges=entry=>entry.fields.start?entry.fields.start+" – "+entry.fields.end:entry.fields.days+" "+translate(entry.fields.days===1?"day":"days");
function renderCalendar(){
 const list=field("calendar"),month=field("month").value;
 list.replaceChildren();
 const all=new Map([...items,...team].map(e=>[e.id,e]));
 const calendar=Array.from(all.values()).filter(e=>e.status==="approved"&&e.fields.start&&e.fields.start.slice(0,7)<=month&&e.fields.end.slice(0,7)>=month);
 calendar.sort((a,b)=>a.fields.start.localeCompare(b.fields.start));
 for(const e of calendar)add(list,"li",ranges(e)+" · "+e.fields.title);
 if(!calendar.length)add(list,"li",translate("No approved leave for this month."));
}
function renderRequests(){
 const history=field("history"),review=field("review");
 history.replaceChildren();review.replaceChildren();
 let approved=0,pending=0;
 for(const row of items){
  if(row.status==="approved")approved+=row.fields.days;
  if(row.status==="pending")pending++;
  add(history,"li",row.fields.title+" · "+ranges(row)+" · "+translate(row.status));
 }
 if(!items.length)add(history,"li",translate("You have no requests yet."));
 field("approved").textContent=approved+" "+translate(approved===1?"day approved":"days approved");
 field("pending").textContent=pending+" "+translate("awaiting review");
 field("reviews").hidden=!can("team_requests");
 for(const row of team){
  const item=add(review,"li",row.fields.title+" · "+ranges(row)+" · "+translate(row.status)+" ");
  if(!can("decide_leave")||row.status!=="pending"||row.ownerId===current.identity?.subject)continue;
  for(const decision of ["approved","rejected"]){
   const button=add(item,"button",translate(decision==="approved"?"Approve":"Decline"));
   button.type="button";
   button.onclick=()=>request("decide_leave",{id:row.id,revision:row.revision,decision});
  }
 }
 if(!team.length)add(review,"li",translate("No requests in your teams."));
 renderCalendar();
}
const keys=new Map();
async function request(operation,args){
 if(inFlight||!can(operation))return;
 const signature=JSON.stringify([operation,args]);
 if(!keys.has(signature))keys.set(signature,crypto.randomUUID());
 inFlight=true;
 try{
  const answer=await api("call",{operation,args,requestKey:keys.get(signature)});
  if(answer.status==="approval"){
   status("Confirm this action in your workspace. Refresh here after deciding.");
   if(embedded)bridgePort.postMessage({type:"approvals",receiptId:answer.receiptId});
  }else{
   keys.delete(signature);
   status(translate("Action status")+" · "+translate(answer.status));
  }
 }catch{status("Could not confirm delivery. Try the same action again to check it.");}
 finally{inFlight=false;}
}
async function refresh(quiet=false){
 if(inFlight)return;
 inFlight=true;
 try{
  const context=await api("context");
  if(context?.environment!=="production")throw Error("Unavailable");
  current=context;
  const choices=field("team"),selected=choices.value;
  choices.replaceChildren();
  for(const t of context.teams??[])choices.add(new Option(t.label,t.id));
  if((context.teams??[]).some(t=>t.id===selected))choices.value=selected;
  field("new").hidden=!can("request_leave")||!choices.options.length;
  const get=async operation=>can(operation)?(await api("call",{operation,args:{}})).result.items:[];
  [items,team]=await Promise.all([get("list_requests"),get("team_requests")]);
  const fingerprint=JSON.stringify([...team,...items].map(e=>[e.id,e.revision,e.status]));
  changes=last&&last!==fingerprint?"Leave requests changed. Review the latest status.":"";
  if(changes){
   keys.clear();
   if(embedded&&context.permissions.includes("notifications"))bridgePort.postMessage({type:"notify",event:"records-changed"});
  }
  last=fingerprint;
  if(changes||!quiet)status(changes||(!choices.options.length&&can("request_leave")?"Ask a workspace admin to assign your team.":"Up to date."));
 }catch{
  items=[];team=[];current=null;
  field("new").hidden=true;
  status("Open the published app in your workspace to view or change leave requests.");
 }finally{renderRequests();inFlight=false;}
}
field("leave").onsubmit=e=>{
 e.preventDefault();
 const values=new FormData(e.currentTarget);
 const start=values.get("start"),end=values.get("end");
 const days=(Date.parse(end)-Date.parse(start))/86400000+1;
 const title=values.get("title").trim();
 if(!title||!Number.isInteger(days)||days<1||days>365){status("Enter a reason and a period of 1–365 days.");return;}
 request("request_leave",{start,end,days,title,teamId:values.get("team")});
};
field("refresh").onclick=()=>refresh();
field("month").value=new Date().toISOString().slice(0,7);
field("month").onchange=renderCalendar;
document.addEventListener("app-language",renderRequests);
refresh();
setInterval(()=>{if(current&&document.visibilityState==="visible")refresh(true);},30000);
`;
