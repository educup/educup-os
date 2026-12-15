import type { LegalDocument } from "@agenteschat/i18n/legal";

export const privacyContact = "hello@educup.io";

export function educupPrivacy(lang: string): LegalDocument {
  const es = lang === "es";
  return {
    title: es ? "Política de privacidad de EducUp OS" : "EducUp OS Privacy Policy",
    updated: "2026-12-15",
    summary: es
      ? "EducUp ofrece EducUp OS para el trabajo de su equipo y colaboradores de 18 años o más. No vendemos datos personales ni mostramos publicidad."
      : "EducUp provides EducUp OS for its team and collaborators aged 18 and over. We do not sell personal data or display advertising.",
    sections: [
      {
        id: "data",
        heading: es ? "Datos y finalidad" : "Data and purposes",
        blocks: [
          es
            ? "Usamos tu nombre, correo, perfil, identificadores y permisos para iniciar sesión y gestionar el acceso. Guardamos mensajes, archivos, tareas y actividad para facilitar el trabajo en equipo. Usamos direcciones IP, información del dispositivo, sesiones y registros de errores para proteger y mantener el servicio. Si activas notificaciones, usamos un identificador del dispositivo para enviarlas."
            : "We use your name, email, profile, identifiers and permissions for sign-in and access control. We store messages, files, tasks and activity for collaboration. We use IP addresses, device information, sessions and error logs to protect and maintain the service. If you enable notifications, we use a device token to deliver them.",
        ],
      },
      {
        id: "permissions",
        heading: es ? "Permisos opcionales" : "Optional permissions",
        blocks: [
          es
            ? "Puedes usar la cámara, el micrófono o la biblioteca para compartir fotos, vídeos y audio. Si aceptas una solicitud de ubicación de un agente, este recibe las coordenadas aproximadas o precisas y, cuando está disponible, la dirección. Puedes rechazar la solicitud o cambiar los permisos en tu dispositivo."
            : "You can use the camera, microphone or media library to share photos, videos and audio. If you accept an agent’s location request, it receives approximate or precise coordinates and an address when available. You can decline the request or change permissions on your device.",
        ],
      },
      {
        id: "recipients",
        heading: es ? "Quién puede acceder" : "Who can access data",
        blocks: [
          es
            ? "Las personas y agentes con acceso a una conversación o recurso pueden ver su contenido. Los administradores gestionan el espacio según sus permisos. Usamos proveedores de alojamiento, almacenamiento, autenticación y notificaciones. Al usar agentes o integraciones, las solicitudes, el contexto pertinente y los archivos necesarios pueden enviarse a proveedores de IA y servicios conectados para completar la tarea. Las respuestas pueden ser visibles en la conversación."
            : "People and agents with access to a conversation or resource can see its contents. Administrators manage the workspace according to their permissions. We use hosting, storage, authentication and notification providers. When you use agents or integrations, requests, relevant context and necessary files may be sent to AI providers and connected services to complete the task. Responses may be visible in the conversation.",
        ],
      },
      {
        id: "deletion",
        heading: es ? "Conservación y eliminación de la cuenta" : "Retention and account deletion",
        blocks: [
          es
            ? "Conservamos los datos mientras sean necesarios para prestar el servicio, protegerlo o cumplir obligaciones legales. En la página de tu cuenta, elige Eliminar cuenta y verifica tu identidad. Al confirmar, cerramos tus sesiones y programamos la eliminación de tu perfil, métodos de acceso y membresías para siete días después. Los mensajes y registros compartidos pueden permanecer sin autor mientras el espacio los conserve. Los registros de auditoría pueden conservar identificadores. Las copias de seguridad pueden conservar datos hasta su rotación."
            : "We retain data as needed to provide and secure the service or meet legal obligations. On your account page, choose Delete account and verify your identity. Once confirmed, we end your sessions and schedule deletion of your profile, sign-in methods and memberships after seven days. Shared messages and records may remain without an author for as long as the workspace retains them. Audit logs may retain identifiers. Backups may retain data until they rotate.",
          es
            ? `Para solicitar acceso, corrección o eliminación de datos o de tu cuenta de EducUp OS, escribe desde tu correo registrado a ${privacyContact} e indica el espacio de trabajo y tu solicitud. Verificaremos tu identidad. No envíes contraseñas. También puedes escribirnos para recibir ayuda o consultar sobre privacidad.`
            : `To request access, correction, data deletion or deletion of your EducUp OS account, email ${privacyContact} from your registered address with your workspace and request. We will verify your identity. Do not send passwords. You can also contact us there for support and privacy questions.`,
        ],
      },
    ],
  };
}
