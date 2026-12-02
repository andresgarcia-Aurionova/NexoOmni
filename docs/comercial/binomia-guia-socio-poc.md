# Guía para el socio comercial: PoC Restaurantes Bionomia

**Reunión de pruebas:** 10:00 a. m., hora de Ciudad de México.  
**Objetivo:** revisar juntos la experiencia, registrar resultados y acordar
ajustes antes de presentarla al cliente final.

Esta es una prueba controlada con datos ficticios o de voluntarios autorizados.
Los restaurantes **A, B y C** son ejemplos; no son las seis instalaciones reales.
No presenten como disponible una función que no haya pasado la prueba.

## Qué contiene la PoC

| Componente | Preparación y estado |
|---|---|
| WhatsApp | Número oficial para esta PoC: **5215599595571**. Se comprobó recepción y respuesta manual en el canal conectado; verificar que el canal de mensajería use el número oficial. |
| Flujo | Bienvenida con aviso de privacidad de prueba, preguntas de nombre, restaurante y motivo, confirmación y transferencia. Está en **borrador**, no inicia nuevas conversaciones mientras siga así. |
| Clasificación | Etiquetas para restaurantes, motivos y niveles. Una prueba real etiquetó A automáticamente; las variantes nuevas para A/B/C aún necesitan pruebas. |
| Nota del contacto | Se configuró guardar el motivo en Notas del contacto; falta comprobar que una ejecución real la cree. No es una nota interna ni se envía al cliente. |
| Horario | Lunes a viernes 09:00–18:00; sábado 09:00–14:00; domingo cerrado, hora de Ciudad de México. Fuera de horario se probó que llegó solo el aviso. **No se han registrado fechas festivas**. |
| QR | Tres imágenes de prueba A/B/C con mensaje genérico. Verificar que apunten al número oficial antes de distribuirlas; el QR no identifica automáticamente el restaurante. |
| Contactos y seguimiento | Etiquetas, campos, respuestas rápidas y una tarea de prueba preparados. Se comprobó el filtro por etiqueta; falta ensayar el caso completo y el recordatorio. |
| Telefonía y voz | Extensiones 2101–2104 configuradas y 2101 observada conectada. El responsable confirma una prueba de llamadas desde la red telefónica (PSTN) y WhatsApp: respondió el agente de voz con IA y transfirió a un agente humano. Queda por repetir y documentar el recorrido con el socio. |
| Calidad | Se guardaron criterios de evaluación y QA está habilitado; falta verificar un análisis real. Esto no demuestra que los análisis automáticos estén activados. |

El flujo funcionó en recorridos anteriores para preguntas, confirmación y
transferencia, pero esos recorridos no prueban las últimas modificaciones.

## Enlaces de contacto para la PoC

El número oficial autorizado para la PoC es **5215599595571**. Los siguientes
enlaces de mensaje usan el mismo texto genérico para que el flujo pregunte por
el restaurante:

| Restaurante de prueba | URL para abrir el chat |
|---|---|
| A | [Abrir WhatsApp — restaurante A](https://wa.me/5215599595571?text=Hola%2C%20quiero%20atenci%C3%B3n) |
| B | [Abrir WhatsApp — restaurante B](https://wa.me/5215599595571?text=Hola%2C%20quiero%20atenci%C3%B3n) |
| C | [Abrir WhatsApp — restaurante C](https://wa.me/5215599595571?text=Hola%2C%20quiero%20atenci%C3%B3n) |

Las tres URL son **idénticas** y no identifican el restaurante; las letras
sirven solo para distinguir el material visual. Las imágenes QR existentes
se crearon para un número provisional anterior: comprobar su contenido antes
de usarlas y, si no coincide con estas URL, generar imágenes nuevas. No se
ha verificado que las imágenes actuales apunten al número oficial.

Para compartir el acceso a una llamada desde WhatsApp:
[Llamar por WhatsApp](https://wa.me/call/5215599595571).
Probar el enlace desde el dispositivo del participante antes de presentarlo.
Es un enlace de llamada, distinto del enlace de chat.

## Antes de comenzar

- [ ] Confirmar participantes, dos teléfonos voluntarios distintos al número
      central y quién interpretará al cliente y al asesor.
- [ ] Acordar la activación del flujo para la prueba controlada; no confundir
      guardar con activar. Recordar que afecta al canal seleccionado.
- [ ] Confirmar que están dentro del horario configurado. Fuera de horario,
      una conversación nueva recibe el aviso y no inicia las preguntas.
      Una ejecución previamente iniciada puede continuar.
- [ ] Tener a mano los QR de prueba y acceso a bandeja, contactos y reportes.
      Escanear no crea contacto: el participante debe enviar el mensaje.
- [ ] Registrar resultado, evidencia, responsable y ajuste sin copiar datos
      sensibles en el registro de pruebas.

## Recorrido sugerido

| Paso | Acción | Qué validar |
|---|---|---|
| 1. Entrada | Escanear el QR A verificado o abrir el enlace A y enviar el mensaje desde un teléfono autorizado. | Abre el número oficial y el mensaje llega a la bandeja. |
| 2. Atención | Contestar nombre, restaurante A y motivo. | Se ven las tres preguntas, la confirmación y la transferencia; el asesor encuentra el contexto y puede responder. |
| 3. Registro | Abrir la ficha del contacto. | Existe la etiqueta A y una nota `Motivo (flujo automático): ...` con la respuesta correcta. Buscar el contacto y filtrar por etiqueta. |
| 4. Segunda prueba | Repetir con otro teléfono y B o C, incluyendo una variante en minúsculas configurada. | Contacto distinto y etiqueta correcta. Registrar la respuesta literal y resultado. |
| 5. Excepciones | Probar una respuesta no reconocida, abandono y mensaje editado. | No atribuir un restaurante incorrecto; acordar intervención manual y observar qué ocurre realmente. |
| 6. Seguimiento | Simular una consulta o queja, asignar responsable y crear tarea. | El asesor ve la información autorizada, puede dar seguimiento y cerrar; registrar qué pasos fueron manuales. |
| 7. Telefonía y voz | Con un voluntario, repetir la llamada desde WhatsApp y desde la red telefónica; si procede, hacer también una llamada saliente. | Respuesta del agente de voz, preguntas, audio y transferencia a una persona. Documentar resultado y extensión utilizada; no dar por probadas las demás extensiones. |
| 8. Reportes y QA | Mostrar reportes disponibles y, si hay análisis, revisar su evaluación. | Distinguir datos de prueba, métricas disponibles y criterios evaluados; no asumir que ya se produjo un análisis. |

Para un mismo teléfono que consulte otro restaurante, revisar cómo queda el
contacto y documentar el nuevo caso sin confundirlo con el anterior. Si es
necesario, registrar el caso manualmente.

## Qué explicar durante la presentación

- El filtro de conversaciones por etiqueta existe, pero las etiquetas son
  **del contacto**: uno con A y B puede aparecer en ambos filtros. No
  constituyen aislamiento entre restaurantes ni un historial independiente
  por visita.
- La clasificación automática solo cubre las respuestas configuradas y
  probadas; el motivo y nivel pueden requerir clasificación manual.
- Transferencia del flujo no demuestra por sí sola asignación a un asesor
  específico. Confirmar quién toma el caso.
- Un aviso de privacidad de prueba está incluido en la bienvenida; no
  equivale a aprobación legal ni a autorización para campañas.
- El aviso de fuera de horario se probó una vez; festivos, repetición y
  reapertura requieren validación adicional.
- Google Reseñas, encuestas, aislamiento por restaurante y contador
  automático de marcaciones no están demostrados como funciones integradas.
  Si se muestran, identificar las acciones manuales o ejemplos ficticios.
- La atención por voz con IA amplía la telefonía saliente acordada
  inicialmente. El responsable confirma que probó entrada y transferencia
  humana por PSTN y WhatsApp; validar juntos los detalles del recorrido y no
  asumir que el asesor recibe automáticamente los datos capturados.

## Registro de resultados

| Prueba | Resultado: aprobado / falló / pendiente | Evidencia y ajuste | Responsable |
|---|---|---|---|
| WhatsApp y QR | | | |
| Preguntas y transferencia | | | |
| Etiqueta y nota automática | | | |
| Asignación y seguimiento | | | |
| Telefonía | | | |
| Horario, QA y reportes | | | |

Al finalizar, acordar ajustes, responsables y una fecha para comprobarlos antes
de la presentación al cliente final. Preparar capturas o video con datos
autorizados como respaldo, identificándolos como grabación.
