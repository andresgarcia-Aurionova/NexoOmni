---
title: "Evitar citas duplicadas entre líneas de WhatsApp"
description: "Detecta cuando un mismo cliente solicita una cita o reserva parecida desde dos números y coordina la atención sin bloquear solicitudes legítimas."
section: "inbox"
role: ["agent", "supervisor", "admin", "owner"]
plan: ["crecimiento", "premium"]
updated: "2026-12-05"
---

## ¿Qué es?

Cuando un cliente escribe desde el mismo número a dos líneas de WhatsApp
conectadas al mismo tenant, NexoOmni mantiene las conversaciones separadas
para respetar cada línea, pero reconoce que pertenecen al mismo contacto.
Antes de crear una cita o reserva repetida, compara la solicitud con las
reservas del contacto.

La protección abarca:

- Citas internas de NexoOmni.
- Reservas creadas por flujos del Inbox.
- Reservas de AgendaPro.
- Reservaciones del recepcionista de voz.

## Cómo detecta una solicitud duplicada

NexoOmni considera idénticas dos solicitudes del mismo contacto cuando
coinciden:

1. La sede, restaurante o área.
2. El servicio o tipo de reserva.
3. La fecha y hora.

También revisa los dos minutos anteriores para detectar solicitudes casi
simultáneas en otra sede o servicio. En ese caso no crea nada de inmediato:
pregunta si se trata de otra reserva intencional o de la misma necesidad.

## Qué ve el cliente

- Si ya existe la misma solicitud, recibe una respuesta breve que explica
  que el equipo ya la está atendiendo y evita crear otra.
- Si la solicitud parece corresponder a otra sede o servicio, se le pregunta
  si realmente desea una segunda reserva.
- Mientras se confirma, la segunda conversación no crea una cita adicional.

## Qué ve el equipo

Todos los agentes que estén en línea en el tenant reciben un aviso visual y
sonoro. El aviso identifica:

- La línea de la solicitud nueva.
- La línea de la solicitud anterior.
- El tipo de reserva o servicio.
- La fecha y hora.
- El contacto involucrado.

Desde el aviso se puede abrir la conversación nueva. NexoOmni no une los
historiales de dos líneas ni borra una conversación para evitar el duplicado.

## Reservas legítimas en distintas sedes

Si el cliente confirmó que desea reservar en otra sede o restaurante, un
agente puede confirmar una segunda reserva desde Agenda o AgendaPro. Esa
confirmación queda registrada como una solicitud distinta, pero no permite
crear dos reservas idénticas para la misma sede, servicio, fecha y hora.

## Preguntas frecuentes

**¿Qué pasa si el cliente usa dos teléfonos personales distintos?**
Primero deben estar vinculados al mismo contacto mediante los teléfonos
alternativos o la fusión manual de contactos. Si aún no están vinculados,
NexoOmni no puede asumir que pertenecen a la misma persona.

**¿Esta protección mezcla reservaciones de tenants distintos?**
No. Todo el control se limita al tenant actual, por lo que dos cuentas nunca
comparten claims, alertas ni datos de reservas.

**¿El aviso sustituye la respuesta al cliente?**
No. El aviso alerta al equipo, mientras que la conversación recibe una
confirmación breve para evitar duplicados sin decir datos técnicos ni exponer
que existen otras líneas.

## Ver también

- [Agenda de citas](../pipelines-y-citas/agenda-de-citas.md)
- [AgendaPro](../integraciones/agendapro.md)
- [Flujos](../automatizaciones-y-flujos/flujos.md)
- [Reservaciones por teléfono](../telefonia/reservaciones-por-telefono.md)
