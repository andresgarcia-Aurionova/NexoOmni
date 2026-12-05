---
title: "Respuesta automática con IA"
description: "Configura al agente de IA para atender con contexto, voz e imágenes en los canales habilitados."
section: "agentes-ia"
role: ["admin", "owner"]
plan: ["crecimiento", "premium"]
updated: "2026-12-05"
---

## ¿Qué es?

Un agente de IA que puede responder automáticamente en los canales
habilitados, usando el tono, las reglas y la base de conocimiento que
definas. Puede interpretar notas de voz e imágenes, mantener el contexto
de esa conversación entre distintos días y transferirla a una persona
cuando corresponde.

## ¿Para quién es?

Un administrador lo configura una vez; a partir de ahí funciona solo
(o como asistente de redacción para los agentes, según cómo lo
actives).

## Cómo se usa

1. Ve a **Agentes IA → Configuración**.
2. Confirma que el operador de la plataforma configuró el servicio de IA.
3. Define el tono, las instrucciones y en qué canales debe responder.
4. Dentro del mismo texto de instrucciones puedes usar dos variables
   que NexoOmni reemplaza automáticamente antes de cada respuesta:
   - `{{current_datetime}}` — la fecha y hora actuales, en la zona
     horaria que definas justo debajo del cuadro de texto.
   - `{{active_promotions}}` — la lista de promociones vigentes *hoy*,
     administradas en **Agentes IA → Configuración → "Promociones
     vigentes"** (cada una con fecha de inicio y fin; se activan y
     desactivan solas, sin que tengas que tocar el texto del agente
     cada mes).
5. Define cuándo debe transferir a un humano (por ejemplo, si el
   cliente pide hablar con una persona, o si la IA detecta que no sabe
   la respuesta).
6. Define el máximo de respuestas automáticas por conversación. Puedes
   configurarlo entre 1 y 50; al llegar al límite el agente espera a que
   una persona use **Reanudar IA** para iniciar un nuevo tramo.
7. Prueba las respuestas en **Agentes IA → Playground** antes de
   activarlo con clientes reales.
8. Si quieres que interprete medios, activa en la misma configuración
   el análisis de imágenes y notas de voz y confirma que la cuenta tenga
   saldo o una clave válida para esas capacidades. El archivo original no
   se añade al contexto: NexoOmni guarda únicamente una transcripción o una
   descripción breve derivada de él.

## Cómo usa la IA los medios y el historial

- Cuando una nota de voz llega, NexoOmni espera a obtener su transcripción
  antes de ejecutar los flujos o la respuesta automática. Así, la respuesta
  se basa en lo que dijo el cliente y no solo en que llegó un audio.
- Cuando llega una imagen con texto adicional, se conservan ambas partes.
  El agente puede considerar tanto el pie de imagen como una descripción
  factual breve del contenido visual.
- Si el análisis falla, el mensaje queda visible en la Bandeja de entrada
  para que una persona lo atienda. La IA no debe inventar lo que contenía
  el archivo.
- La continuidad anterior se consulta solo dentro de la misma conversación
  y línea conectada. Si un cliente cambia de tema, la IA puede preguntar una
  sola vez si desea continuar el asunto anterior o comenzar uno nuevo.
- Una queja, una solicitud de atención humana o una pregunta sin información
  aprobada se traslada al equipo. La IA puede responder antes con un
  reconocimiento breve y empático, sin prometer una resolución no confirmada.

Para limitar la respuesta automática a una sola línea de WhatsApp conectado,
selecciónala en **Línea de WhatsApp conectado para la respuesta automática**.
Mantén habilitado el canal **WhatsApp (conectado)** en la selección de canales.
Si no seleccionas una línea, el agente puede responder en todos los canales
habilitados. Si la línea se desconecta o elimina, la selección se conserva y
no se habilitan automáticamente otras líneas. La modificación aplica a
mensajes posteriores; una respuesta ya en preparación podría continuar.

Esta selección no integra el agente con un flujo activo: el flujo tiene
prioridad y la respuesta automática solo interviene cuando el flujo no consume
el mensaje. El agente no consulta ni registra citas por sí solo.

## Preguntas frecuentes

**Escribí `{{current_datetime}}` en el prompt pero el agente no sabe
qué día es — ¿por qué?**
Antes de esta función, cualquier variable que escribieras se enviaba
tal cual al modelo (como texto literal) — nunca se reemplazaba por un
valor real. Ahora sí: si tu agente sigue sin saber la fecha, revisa que
hayas escrito la variable exactamente como `{{current_datetime}}` (sin
espacios ni mayúsculas distintas).

**¿Puedo tener varias promociones vigentes al mismo tiempo?**
Sí — `{{active_promotions}}` incluye todas las que cubran la fecha de
hoy, no solo una.

**¿Responde en Facebook e Instagram también?**
Sí, cuando ese canal esté incluido en el alcance configurado y tenga un
conector activo. Las conversaciones y líneas siguen separadas; una conexión
no presta contexto automáticamente a otra.

**¿Necesito un agente distinto por restaurante, sede o canal?**
Normalmente no. Es más seguro mantener un agente base con una política común
y perfilar cada sede mediante la etiqueta de la conexión y la base de
conocimiento: nombre comercial, tono, horario, promociones y reglas aprobadas.
Usa agentes o cuentas separados solo cuando también necesites aislamiento de
permisos, equipos humanos, credenciales, facturación o datos.

**¿Puede confirmar reservaciones por sí sola?**
Solo si el flujo está conectado a una fuente real de disponibilidad y recibió
una confirmación del sistema. Sin esa evidencia, debe recopilar los datos
necesarios y transferir; una conversación convincente no equivale a una
reserva creada.

**¿Puedo ver cuánto está costando el uso de IA?**
Sí, en **Agentes IA → Uso** se muestra el consumo por modo (respuesta
automática, análisis, redacción asistida) y periodo.

**El aviso de IA sigue visible, ¿quiere decir que está escribiendo?**
No. El aviso indica que la respuesta automática está activa en esa
conversación; no es un indicador de escritura. Si alcanza el límite de
respuestas configurado para ese chat, verás el contador y **Reiniciar IA**
para darle un nuevo límite. Úsalo solo si quieres que el agente vuelva a
contestar automáticamente.

**Uso WhatsApp conectado, ¿las confirmaciones del canal detienen la IA?**
No. NexoOmni reconoce la confirmación de su propio envío y la conserva
como la misma respuesta automática, aunque llegue antes que el resultado
del envío. Una respuesta de un operador identificado en el canal o enviada
desde la app de WhatsApp Business sí cuenta como intervención humana.
Un mensaje de origen desconocido no se atribuye automáticamente a un humano.

**Solo veo el teléfono o falta la foto del cliente, ¿cómo actualizo su ficha?**
El nombre y la foto se completan con los nuevos mensajes cuando el canal
los proporciona. Para conversaciones existentes, usa **Sincronizar fotos
y mensajes** en la configuración del canal conectado. Se conserva un nombre
personalizado; solo se reemplazan nombres genéricos o numéricos. Si el canal
no proporciona una foto, NexoOmni muestra las iniciales.

**¿La IA puede escribir el mensaje pero dejar que yo lo revise antes
de enviarlo?**
Sí — desde el compositor del Inbox, el botón de redacción con IA
sugiere una respuesta que puedes editar antes de enviar, sin que se
envíe sola.

**¿Puede revisar constancias fiscales y tickets enviados en PDF?**
Sí. Activa **Analizar imágenes y documentos PDF** en la configuración
del análisis automático. La auto-respuesta espera el resultado antes de
contestar, tanto para una foto como para un PDF. Para una constancia fiscal comprueba legibilidad, RFC, nombre
o razón social, código postal fiscal y régimen. Para un ticket comprueba
comercio, fecha, importe total y folio. Solo informa qué campos están
presentes o faltan; no copia sus valores al contexto de la conversación.

Si el archivo está protegido, borroso, cortado, vacío o no es el tipo esperado, la IA
no lo marca como válido y solicita una copia legible o una fotografía más
nítida. El uso de CFDI debe confirmarse directamente con el cliente,
porque normalmente no aparece en la constancia fiscal.

## Ver también

- [Base de conocimiento](./base-de-conocimiento.md)
- [Panel de Nexo Memory](../nexo-memory/panel-de-memoria.md)
