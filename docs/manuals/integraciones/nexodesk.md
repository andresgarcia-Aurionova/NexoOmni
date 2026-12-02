---
title: "NexoDesk: acceso integrado por cliente"
description: "Preparar y habilitar el piloto privado de la mesa de ayuda bajo el dominio de NexoOmni."
---

# NexoDesk: acceso integrado por cliente

**Estado: experimental, cambios locales; no desplegado ni aprobado para datos reales.**
NexoDesk es un aplicativo y una base separados. El cliente lo ve en el mismo dominio,
en `/desk/`, sin un segundo inicio de sesion. No incluye aun conexion real de canales.

## Requisitos

- Operador de plataforma autorizado por el propietario; ser owner/admin de un cliente
  no concede este permiso.
- Migracion `194_nexodesk_access.sql` revisada y aplicada primero en staging.
- Backend NexoDesk alpha.8 con PostgreSQL independiente, accesible desde el servidor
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

## Limites y errores

- 401: se requiere sesion valida.
- 403: cliente/miembro/suscripcion no autorizado o rol de consulta intentando escribir.
- 409: conflicto de version o solicitud de pasarela repetida.
- 503: pasarela sin configurar, base no disponible o backend no alcanzable.
- El sandbox de mensajes y los webhooks reales no estan disponibles en este runtime.
- Deshabilitar no elimina contenido ya descargado de una pestaña abierta; se bloquea
  la siguiente consulta. No equivale a borrar ni a revocar datos locales del navegador.
- Un origen compartido implica confianza compartida frente a XSS. No se reenvian
  cookies al otro VPS, pero los scripts siguen bajo el mismo origen web.
- Este piloto es para personal interno. Las organizaciones del ticket no limitan
  visibilidad y no hay portal separado de solicitantes externos.

## Operacion segura

No añadir un proxy de borde directo desde `/desk/` al backend: saltaria la comprobacion
de sesion y habilitacion. El Route Handler de NexoOmni firma solicitudes acotadas con
tenant/usuario/rol, cuerpo, ruta, timestamp y nonce. El backend rechaza acceso sin firma.
No se transfieren las credenciales de Supabase a NexoDesk.

Linux/Docker y la migracion contra PostgreSQL 17 ya se validaron localmente. No desplegar
en produccion hasta validar TLS, RLS en Supabase de prueba completo,
dos cuentas aisladas, cierre de sesion, revocacion, carga y restauracion de respaldos,
y completar revision humana de seguridad. No se han modificado canales ni servicios activos.
