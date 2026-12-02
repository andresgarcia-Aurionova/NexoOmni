---
title: "NexoDesk: acceso integrado por cliente"
description: "Preparar y habilitar el piloto privado de la mesa de ayuda bajo el dominio de NexoOmni."
---

# NexoDesk: acceso integrado por cliente

**Estado: experimental, cambios locales; no desplegado ni aprobado para datos reales.**
NexoDesk es un aplicativo y una base separados. El cliente lo ve en el mismo dominio,
en `/desk/`, sin un segundo inicio de sesion. Desde la version 0.2 recibe eventos de
los canales de NexoOmni y puede responder por ellos (ver **Canales**).

## Requisitos

- Operador de plataforma autorizado por el propietario; ser owner/admin de un cliente
  no concede este permiso.
- Migraciones `198_nexodesk_access.sql` y `214_nexodesk_channel_events.sql` revisadas y
  aplicadas primero en staging.
- Backend NexoDesk 0.2.0 con PostgreSQL independiente, accesible desde el servidor
  NexoOmni mediante HTTPS verificado y firewall/red privada.
- Variables exclusivas de servidor: `NEXODESK_INTERNAL_URL` (origen HTTPS sin ruta),
  `NEXODESK_GATEWAY_KEY` (32 bytes aleatorios en hexadecimal) y dominio visible
  `NEXT_PUBLIC_SITE_URL`. Nunca usar prefijo publico para la clave ni compartirla por chat.

## Habilitar o deshabilitar

1. Entrar al panel de plataforma, bloque **NexoDesk**.
2. Seleccionar el cliente y esperar a que se consulte su estado.
3. Habilitar solo despues de preparar el piloto. Confirmar la accion.
4. El personal del cliente vera **NexoDesk** al recargar la navegacion o volver a enfocar
   la ventana. El enlace abre `/desk/` como documento completo bajo el mismo dominio.
5. Para pausar, seleccionar el cliente y deshabilitar. Los datos se conservan; nuevas
   solicitudes se deniegan. Operaciones ya autorizadas pueden terminar.

Sin registro de habilitacion, NexoDesk esta deshabilitado. La decision se comprueba
en servidor en **cada solicitud**, no solo ocultando el menu. Tambien se requiere
miembro activo y suscripcion vigente. Viewer puede consultar pero no escribir;
los demas roles operativos pueden gestionar tickets/notas/tareas del tenant.
El acceso del operador global no da acceso automatico al contenido de los clientes.

Cada cambio guarda actor, cuenta, fecha y version en auditoria. Si otro operador cambia
el estado simultaneamente se informa conflicto y se debe volver a consultar.
Si se pierde una respuesta, revisar el estado antes de repetir: no asumir que fallo.

## Canales

Al **habilitar** un cliente se crea o reactiva su endpoint interno `NexoDesk`
(tipo `nexodesk`, oculto en la API publica de webhooks) apuntando a
`NEXODESK_INTERNAL_URL/desk/integrations/nexoomni/events`. Al deshabilitar se desactiva.
La respuesta del panel incluye `events`: `active`, `disabled` o `error`; si es
`error` el acceso quedo cambiado pero el endpoint no: repetir deshabilitar/habilitar.

- Eventos: `message.received` (WhatsApp, correo, Messenger, Instagram, comentarios
  publicos y chat web, con canal, contacto y asunto) y `message.sent` (respuestas
  de agentes desde la bandeja de NexoOmni). Cada cliente firma con un secreto derivado
  de la clave de pasarela; no hay secretos nuevos que copiar.
- Latencia: el worker de entregas corre cada ~60 s y necesita `APP_URL` y
  `WEBHOOK_DELIVERY_WORKER_SECRET`. Reintenta 3 veces y luego deja la entrega en
  fallidas. Tras 15 fallos seguidos el endpoint se desactiva: corregir la causa y
  deshabilitar/habilitar el cliente para reactivarlo con contador en cero.
- Respuestas desde NexoDesk: `POST /api/internal/nexodesk/reply` firmado con una
  clave derivada (`t=…,v1=…`, tolerancia 60 s, cuerpo <= 8 KB, id de un solo uso
  registrado en `nexodesk_reply_requests`). Se valida acceso habilitado, usuario
  activo con rol agente o superior, conversacion del mismo cliente y derechos del
  canal. WhatsApp respeta la ventana de 24 h (409). Estas respuestas no generan
  `message.sent` para evitar duplicados.
- NexoDesk espera 15 s; si NexoOmni envia despues de ese plazo NexoDesk lo marcara
  fallido aunque el mensaje haya salido. Revisar la conversacion antes de reintentar.
## Limites y errores

- 401: se requiere sesion valida.
- 403: cliente/miembro/suscripcion no autorizado o rol de consulta intentando escribir.
- 409: conflicto de version o solicitud de pasarela repetida.
- 503: pasarela sin configurar, base no disponible o backend no alcanzable.
- Deshabilitar no elimina contenido ya descargado de una pestaña abierta; se bloquea
  la siguiente consulta. No equivale a borrar ni a revocar datos locales del navegador.
- Un origen compartido implica confianza compartida frente a XSS. No se reenvian
  cookies al otro VPS, pero los scripts siguen bajo el mismo origen web.
- Este acceso es para personal interno. Los solicitantes externos solo ven el portal
  de seguimiento de su propio ticket (ver **Portal de soporte**).

## Rutas de apoyo para NexoDesk 0.5

Todas exigen sesion, NexoDesk habilitado y rol agente o superior; NexoDesk las llama
desde el navegador bajo el mismo dominio.

- `GET /api/nexodesk/templates?conversation_id=`: plantillas de WhatsApp aprobadas del
  canal de la conversacion, ruta de envio (`/api/whatsapp/send` o
  `/api/omnichannel/zernio/send`) y si la ventana de 24 h sigue abierta. El envio usa
  las rutas existentes, por lo que aplica las mismas validaciones y genera `message.sent`.
- `GET /api/nexodesk/call-summary?call_id=&phone=&at=`: transcripcion y resumen de una
  llamada del conmutador (requiere telefonia Yeastar). Busca por id de llamada y, si no
  coincide, por numero dentro de ±10 min. Un agente solo ve sus llamadas; supervisor o
  superior ve las de la cuenta. Las grabaciones no se exponen.

## Portal de soporte

`/soporte/<token>` es publico y sin sesion: muestra estado, linea de tiempo y solucion
de un solo ticket, articulos publicados de la base de conocimiento y la encuesta de
satisfaccion (1-5). NexoDesk genera el token (32 bytes, solo se guarda su hash, con
caducidad). NexoOmni nunca expone NexoDesk al navegador: el servidor llama a
`NEXODESK_INTERNAL_URL/desk/integrations/nexoomni/portal` firmando `t=…,v1=…` con una
clave derivada (`nexodesk-portal:v1`). Limite por IP: 30 consultas y 10 calificaciones
por minuto. La pagina envia `no-referrer` y `noindex`.

## Operacion segura

No añadir un proxy de borde directo desde `/desk/` al backend: saltaria la comprobacion
de sesion y habilitacion. El Route Handler de NexoOmni firma solicitudes acotadas con
tenant/usuario/rol, cuerpo, ruta, timestamp y nonce. El backend rechaza acceso sin firma.
No se transfieren las credenciales de Supabase a NexoDesk.

Linux/Docker y la migracion contra PostgreSQL 17 ya se validaron localmente. No desplegar
en produccion hasta validar TLS, RLS en Supabase de prueba completo,
dos cuentas aisladas, cierre de sesion, revocacion, carga y restauracion de respaldos,
y completar revision humana de seguridad. Los envios de canales solo añaden el evento `message.sent` tras un envio exitoso; un
fallo del evento no afecta al envio.
