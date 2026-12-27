/** Copies travel with the exported project. Only original labels are translated. Never inspect a member's input or fetched records. */
const labels: Record<string, [string, string]> = {
  Print: ["Imprimir", "Imprimir"],
  Continue: ["Continuar", "Continuar"],
  Title: ["Título", "Título"],
  Priority: ["Prioridad", "Prioridade"],
  Normal: ["Normal", "Normal"],
  High: ["Alta", "Alta"],
  Details: ["Detalles", "Detalhes"],
  Close: ["Cerrar", "Fechar"],
  "Work by team": ["Trabajo por equipo", "Trabalho por equipe"],
  Team: ["Equipo", "Equipe"],
  Completed: ["Completado", "Concluído"],
  Remaining: ["Pendiente", "Restante"],
  Product: ["Producto", "Produto"],
  Design: ["Diseño", "Design"],
  Period: ["Período", "Período"],
  From: ["Desde", "De"],
  To: ["Hasta", "Até"],
  "Weekly progress": ["Progreso semanal", "Progresso semanal"],
  "Product · 80%": ["Producto · 80%", "Produto · 80%"],
  "Design · 60%": ["Diseño · 60%", "Design · 60%"],
  "Pending review": ["Pendiente de revisión", "Em análise"],
  "Open the host to review this request before it runs.": [
    "Abre tu espacio para revisar esta solicitud antes de ejecutarla.",
    "Abra seu espaço para revisar a solicitação antes de executá-la.",
  ],
  "Review request": ["Revisar solicitud", "Revisar solicitação"],
  Pages: ["Páginas", "Páginas"],
  Overview: ["Resumen", "Visão geral"],
  Workspace: ["Espacio de trabajo", "Espaço de trabalho"],
  "Enable updates": ["Activar avisos", "Ativar avisos"],
  Request: ["Solicitud", "Solicitação"],
  Submit: ["Enviar", "Enviar"],
  "Monthly report": ["Informe mensual", "Relatório mensal"],
  "28 of 40 tasks complete": ["28 de 40 tareas completadas", "28 de 40 tarefas concluídas"],
  Inventory: ["Inventario", "Estoque"],
  Item: ["Artículo", "Item"],
  "Add item": ["Añadir artículo", "Adicionar item"],
  "Edit item": ["Editar artículo", "Editar item"],
  Remove: ["Quitar", "Remover"],
  Theme: ["Tema", "Tema"],
  System: ["Sistema", "Sistema"],
  Light: ["Claro", "Claro"],
  Dark: ["Oscuro", "Escuro"],
  Text: ["Texto", "Texto"],
  "Local example saved. Connect a backend to share requests.": [
    "Ejemplo guardado en este dispositivo. Conecta una base de datos para compartir solicitudes.",
    "Exemplo salvo neste dispositivo. Conecte um banco de dados para compartilhar solicitações.",
  ],
  "Editable example · Sample data": ["Ejemplo editable · Datos ficticios", "Exemplo editável · Dados fictícios"],
  "Public information": ["Información pública", "Informações públicas"],
  "Customer portal": ["Portal de clientes", "Portal do cliente"],
  "Updates require confirmation in the workspace": [
    "Confirma los cambios en tu espacio de trabajo",
    "Confirme as alterações no espaço de trabalho",
  ],
};
const leaveLabels: Record<string, [string, string]> = {
  "My requests": ["Mis solicitudes", "Meus pedidos"],
  Updates: ["Novedades", "Atualizações"],
  "Checking access…": ["Comprobando acceso…", "Verificando acesso…"],
  Refresh: ["Actualizar", "Atualizar"],
  "Review pending actions": ["Revisar acciones pendientes", "Revisar ações pendentes"],
  "Request time off": ["Solicitar días libres", "Solicitar folga"],
  Reason: ["Motivo", "Motivo"],
  "Annual leave": ["Vacaciones", "Férias"],
  "First day": ["Primer día", "Primeiro dia"],
  "Last day": ["Último día", "Último dia"],
  "Includes weekends. Check the dates and confirm the action in your workspace.": [
    "Se incluyen los fines de semana. Revisa las fechas y confirma en tu espacio de trabajo.",
    "Inclui fins de semana. Revise as datas e confirme no espaço de trabalho.",
  ],
  "Prepare request": ["Preparar solicitud", "Preparar pedido"],
  "Leave calendar": ["Calendario de ausencias", "Calendário de ausências"],
  Month: ["Mes", "Mês"],
  History: ["Historial", "Histórico"],
  "Team requests": ["Solicitudes del equipo", "Pedidos da equipe"],
  days: ["días", "dias"],
  day: ["día", "dia"],
  "days approved": ["días aprobados", "dias aprovados"],
  "day approved": ["día aprobado", "dia aprovado"],
  "awaiting review": ["en espera de revisión", "em análise"],
  "No approved leave for this month.": ["No hay ausencias aprobadas este mes.", "Nenhuma ausência aprovada neste mês."],
  "You have no requests yet.": ["Aún no tienes solicitudes.", "Você ainda não fez pedidos."],
  Approve: ["Aprobar", "Aprovar"],
  Decline: ["Rechazar", "Recusar"],
  "No requests in your teams.": ["No hay solicitudes en tus equipos.", "Suas equipes não têm pedidos."],
  pending: ["pendiente", "pendente"],
  approved: ["aprobada", "aprovado"],
  rejected: ["rechazada", "recusado"],
  done: ["completada", "concluído"],
  expired: ["vencida", "expirado"],
  "Action status": ["Estado", "Estado"],
  "Confirm this action in your workspace. Refresh here after deciding.": [
    "Confirma la operación en tu espacio de trabajo y actualiza esta página.",
    "Confirme a ação no espaço de trabalho e atualize esta página.",
  ],
  "Could not confirm delivery. Try the same action again to check it.": [
    "No se pudo confirmar el envío. Repite la misma acción para comprobarlo.",
    "Não foi possível confirmar o envio. Repita a ação para verificar.",
  ],
  "Leave requests changed. Review the latest status.": [
    "Las solicitudes han cambiado. Revisa su estado actual.",
    "Os pedidos mudaram. Confira o estado atual.",
  ],
  "Ask a workspace admin to assign your team.": [
    "Pide a un administrador que te asigne un equipo.",
    "Peça a um administrador que indique sua equipe.",
  ],
  "Up to date.": ["Al día.", "Tudo atualizado."],
  "Open the published app in your workspace to view or change leave requests.": [
    "Abre la app publicada en tu espacio de trabajo para ver o cambiar las solicitudes.",
    "Abra o app publicado no espaço de trabalho para ver ou alterar pedidos.",
  ],
  "Enter a reason and a period of 1–365 days.": [
    "Escribe el motivo y elige un período de 1 a 365 días.",
    "Informe o motivo e escolha um período de 1 a 365 dias.",
  ],
};
for (const [key, es, pt] of [
  ["user", "un usuario", "um usuário"],
  ["channel", "un canal", "um canal"],
  ["role", "un rol", "uma função"],
  ["agent", "un agente", "um agente"],
] as const) {
  labels["Choose a " + key] = ["Elige " + es, "Escolha " + pt];
  labels["Select a " + key] = ["Selecciona " + es, "Selecione " + pt];
}
export function translations(leave: boolean) {
  const used = leave ? { ...labels, ...leaveLabels } : labels;
  return `const translations=${JSON.stringify(used)};
const localized=[];
const translate=text=>{
 const lang=document.documentElement.lang.toLowerCase().split("-")[0];
 const value=Object.hasOwn(translations,text)?translations[text]:null;
 return value&&(lang==="es"||lang==="pt")?value[lang==="es"?0:1]:text;
};
let lastNotice="";
const status=text=>{lastNotice=text; const out=one("[data-status]");if(out)out.textContent=translate(text)};
for(const container of document.querySelectorAll("main,footer,header button")){
 const walker=document.createTreeWalker(container,NodeFilter.SHOW_TEXT);
 for(let node=walker.nextNode();node;node=walker.nextNode()){
  const key=node.data.trim();
  if(!Object.hasOwn(translations,key))continue;
  const original=node.data,n=node;
  localized.push(()=>{n.data=original.replace(key,()=>translate(key))});
 }
 for(const element of container.querySelectorAll("[placeholder],[aria-label]")){
  for(const attr of ["placeholder","aria-label"]){
   const key=element.getAttribute(attr);
   if(key&&Object.hasOwn(translations,key))localized.push(()=>element.setAttribute(attr,translate(key)));
  }
 }
}
const language=locale=>{
 document.documentElement.lang=locale;
 for(const task of localized)task();
 if(lastNotice)status(lastNotice);
 document.dispatchEvent(new Event("app-language"));
};
language(navigator.language||"en");
`;
}
