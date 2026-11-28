// Cloudflare Worker — keep BOT_TOKEN and ADMIN_CHAT_ID in Worker Secrets.
const json = (data, status=200) => new Response(JSON.stringify(data), {status,headers:{"Content-Type":"application/json","Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"Content-Type","Access-Control-Allow-Methods":"GET,POST,OPTIONS"}});
const random = n => [...crypto.getRandomValues(new Uint8Array(n))].map(x=>x.toString(16).padStart(2,"0")).join("");
async function tg(env, method, body){const r=await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});const j=await r.json();if(!j.ok)throw new Error(j.description||"Telegram API error");return j.result;}
async function getReq(env,id){return await env.REQUESTS.get(id,"json");}
async function putReq(env,x){await env.REQUESTS.put(x.id,JSON.stringify(x),{expirationTtl:60*60*24*30});}
function safe(s){return String(s||"").replace(/[<>&]/g,c=>({"<":"&lt;",">":"&gt;","&":"&amp;"}[c]));}
async function notifyAdmin(env,x,photo){
 const text=`طلب خدمة خاصة جديد\nرقم الطلب: ${x.id}\nالاسم: ${safe(x.name)}\nالمواليد: ${safe(x.birth)}\nالهاتف: ${safe(x.phone)}\nالمحافظة: ${safe(x.province)}\nالعنوان: ${safe(x.address)}\nملاحظات: ${safe(x.details||"لا يوجد")}\nأجور الخدمة المذكورة: 15000 د.ع — ليست رسماً حكومياً\nحالة الدفع: ${photo?"وصل إثبات صورة للمراجعة":"لم يصل إثبات بعد"}\nتنبيه: راجع الإيصال يدوياً ولا تطلب PIN أو رقم شحن سري.`;
 const reply_markup={inline_keyboard:[[{text:"موافقة على استلام الخدمة",callback_data:`${x.id}|approve`},{text:"رفض الطلب",callback_data:`${x.id}|reject`}]]};
 if(photo){await tg(env,"sendPhoto",{chat_id:env.ADMIN_CHAT_ID,photo,caption:text.slice(0,950),reply_markup});}
 else{await tg(env,"sendMessage",{chat_id:env.ADMIN_CHAT_ID,text,reply_markup});}
}
export default {
 async fetch(req,env){
  const url=new URL(req.url);
  if(req.method==="OPTIONS")return new Response(null,{headers:{"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"Content-Type","Access-Control-Allow-Methods":"GET,POST,OPTIONS"}});
  if(url.pathname==="/telegram-webhook"&&req.method==="POST"){
   const update=await req.json();
   if(update.callback_query){
    const q=update.callback_query;const [id,action]=(q.data||"").split("|");
    if(q.from?.id && String(q.message?.chat?.id)!==String(env.ADMIN_CHAT_ID)){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"غير مخوّل"});return json({ok:true});}
    const x=await getReq(env,id);
    if(x&&["approve","reject"].includes(action)){
     x.status=action==="approve"?"approved":"rejected";x.reviewedAt=new Date().toISOString();await putReq(env,x);
     await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:action==="approve"?"تمت الموافقة":"تم الرفض"});
     await tg(env,"editMessageReplyMarkup",{chat_id:q.message.chat.id,message_id:q.message.message_id,reply_markup:{inline_keyboard:[]}});
     await tg(env,"sendMessage",{chat_id:env.ADMIN_CHAT_ID,text:`تم تحديث الطلب ${id}: ${x.status==="approved"?"موافقة على استلام الخدمة":"رفض"}`});
    }else{await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"الطلب غير موجود أو انتهت صلاحيته"});}
   }
   return json({ok:true});
  }
  if(url.pathname==="/api/create"&&req.method==="POST"){
   try{
    const b=await req.json();
    for(const k of ["name","birth","phone","province","address"])if(!String(b[k]||"").trim())return json({error:"يرجى إكمال الحقول المطلوبة"},400);
    if(!b.consent)return json({error:"الموافقة على استخدام البيانات مطلوبة"},400);
    const id="MLF-"+Date.now().toString(36).toUpperCase()+"-"+random(3).toUpperCase();
    const accessToken=random(24);
    const x={id,accessToken,name:String(b.name).slice(0,90),birth:String(b.birth).slice(0,10),phone:String(b.phone).slice(0,18),province:String(b.province).slice(0,40),address:String(b.address).slice(0,140),details:String(b.details||"").slice(0,500),status:"created",createdAt:new Date().toISOString()};
    await putReq(env,x);await notifyAdmin(env,x,null);
    return json({requestId:id,accessToken});
   }catch(e){return json({error:"تعذر إنشاء الطلب أو إشعار الإدارة"},500);}
  }
  if(url.pathname==="/api/payment"&&req.method==="POST"){
   try{
    const fd=await req.formData(),id=String(fd.get("requestId")||""),token=String(fd.get("accessToken")||""),file=fd.get("proof");
    const x=await getReq(env,id);if(!x||x.accessToken!==token)return json({error:"بيانات المتابعة غير صحيحة"},403);
    if(!(file instanceof File)||file.size>4*1024*1024||!["image/jpeg","image/png","image/webp"].includes(file.type))return json({error:"صورة الإيصال غير صالحة أو أكبر من 4MB"},400);
    // The image is forwarded to the private admin chat and is not stored in KV.
    const tgForm=new FormData();tgForm.append("chat_id",env.ADMIN_CHAT_ID);tgForm.append("photo",file,file.name||"receipt.jpg");
    tgForm.append("caption",`إثبات دفع لمراجعة يدوية — الطلب ${id}\nملاحظة: ${String(fd.get("paymentNote")||"").slice(0,160)}\nلا تعتبر الصورة إثباتاً نهائياً حتى التحقق منها.`);
    const r=await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendPhoto`,{method:"POST",body:tgForm});const j=await r.json();if(!j.ok)throw new Error("telegram upload failed");
    x.status="payment_received";x.paymentReceivedAt=new Date().toISOString();await putReq(env,x);
    await tg(env,"sendMessage",{chat_id:env.ADMIN_CHAT_ID,text:`وصل إثبات دفع للطلب ${id}. راجع الصورة السابقة، ثم استخدم أزرار الطلب الأصلي للموافقة أو الرفض.`});
    return json({ok:true});
   }catch(e){return json({error:"تعذر إرسال إثبات الدفع. حاول لاحقاً."},500);}
  }
  if(url.pathname==="/api/status"&&req.method==="GET"){
   const id=url.searchParams.get("id")||"",token=url.searchParams.get("token")||"",x=await getReq(env,id);
   if(!x||x.accessToken!==token)return json({error:"الطلب غير موجود أو رابط المتابعة غير صحيح"},404);
   return json({status:x.status,createdAt:x.createdAt});
  }
  return json({error:"Not found"},404);
 }
};
