const copy = {
  en: {
    read: "Read only",
    write: "Read and request changes",
    development: [
      "View project source and drafts you can access.",
      "Read source, edit permitted projects and request releases. Human approvals stay with you.",
    ],
    operations: [
      "Read the records this app allows you to see.",
      "Read permitted records and request changes. Each write requires your approval.",
    ],
    bound: "Only this endpoint. This connection does not grant access to chat or other apps.",
  },
  es: {
    read: "Solo lectura",
    write: "Leer y solicitar cambios",
    development: [
      "Consultar el código y los borradores que tienes permiso para ver.",
      "Leer código, editar proyectos autorizados y solicitar publicaciones. Las aprobaciones quedan en tus manos.",
    ],
    operations: [
      "Consultar los registros que la aplicación te permite ver.",
      "Leer registros permitidos y proponer cambios. Cada escritura requiere tu aprobación.",
    ],
    bound: "Solo este destino. Esta conexión no da acceso al chat ni a otras aplicaciones.",
  },
  pt: {
    read: "Só leitura",
    write: "Ler e solicitar alterações",
    development: [
      "Ver o código e os rascunhos aos quais você tem acesso.",
      "Ler código, editar projetos autorizados e solicitar publicações. As aprovações continuam com você.",
    ],
    operations: [
      "Ler os registros que este app permite que você veja.",
      "Ler registros permitidos e propor alterações. Cada gravação exige sua aprovação.",
    ],
    bound: "Apenas este endereço. A conexão não dá acesso ao chat nem a outros aplicativos.",
  },
} as const;
export function studioConsent(language: string, resource?: string) {
  if (!resource) return;
  const c = language.startsWith("es") ? copy.es : language.startsWith("pt") ? copy.pt : copy.en;
  const [readHelp, writeHelp] = resource.endsWith("/apps") ? c.development : c.operations;
  return { read: c.read, write: c.write, readHelp, writeHelp, bound: c.bound };
}
