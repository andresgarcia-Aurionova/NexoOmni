# Pendientes del responsable: PoC Restaurantes Bionomia

**Corte:** configuración revisada antes de la reunión de pruebas de las
10:00 a. m., hora de Ciudad de México. La reunión con el socio sirve para
detectar ajustes antes de la presentación al cliente final; no es una
certificación de todo el proyecto.

## Antes y durante la reunión

- [ ] Acordar con el socio la activación controlada del flujo `PoC BINOMIA`.
      Actualmente está en **borrador**. Comprobar el canal seleccionado y
      decidir al terminar si debe quedar activo o volver a pausarse.
- [ ] Tener dos teléfonos de voluntarios autorizados y los tres QR finales.
      Escanearlos y confirmar que abren el número oficial **5215599595571**;
      si no coinciden, generar QR nuevos con los enlaces de la guía. Los QR
      tienen texto genérico y no atribuyen el restaurante automáticamente.
- [ ] Completar el recorrido de WhatsApp en horario: nombre, restaurante,
      motivo, confirmación, transferencia y respuesta humana. Verificar que
      el motivo se cree en **Notas del contacto**; no esperar notas
      retroactivas para respuestas anteriores.
- [ ] Probar A/B/C y variantes configuradas, incluidas minúsculas, anotando
      exactamente qué respuestas se reconocen. Comprobar que una respuesta
      no reconocida no se clasifique incorrectamente y definir revisión
      manual. La coincidencia no interpreta cualquier variante.
- [ ] Confirmar quién toma el caso, probar asignación y, si habrá dos usuarios,
      transferencia entre ellos. Verificar la política deseada de escritura de
      notas internas: el permiso indicado por el responsable y la implementación
      observada anteriormente pueden diferir; no se ha confirmado en producción.
- [ ] Registrar los festivos aprobados en la configuración del horario.
      El aviso menciona festivos, pero actualmente no hay fechas registradas.
- [ ] Probar repetición del aviso en el mismo cierre, reapertura, un festivo
      configurado y continuación de una ejecución ya iniciada. No modificar el
      horario de producción solo para hacer una prueba sin autorización.
- [ ] Repetir y documentar con el socio la prueba de voz por PSTN y WhatsApp:
      el responsable confirma que el agente IA respondió y transfirió a un
      humano por ambos medios. Comprobar preguntas, audio y contexto recibido.
      Probar llamada saliente y las extensiones 2101–2104 que se necesiten.
- [ ] Validar una tarea y su recordatorio, revisar los reportes visibles y
      comprobar QA sobre un análisis real. Los criterios guardados no prueban
      que el análisis automático esté habilitado.
- [ ] Definir responsables y suplentes por restaurante, criterios de
      clasificación y proceso manual de escalamiento y seguimiento.
- [ ] Registrar incidencias y preparar material de respaldo con datos
      autorizados. Se observaron errores intermitentes de actualización en
      tiempo real; si una conversación no se actualiza, usar **Actualizar
      conversación** y documentar el caso. La causa no está diagnosticada.

## Voz: propuesta adicional

- [ ] Confirmar con el socio y cliente el alcance de voz entrante: el alcance
      inicial contemplaba telefonía **saliente**. El responsable ya probó
      respuesta IA y transferencia humana por PSTN y WhatsApp.
- [ ] Documentar la plataforma, el destino de transferencia autorizado y
      qué información llega al asesor. Las extensiones por sí solas no
      identifican una cola ni demuestran transferencia de contexto.
- [ ] Probar los resultados ante destino ocupado, no disponible o fallo.
      Un prompt no crea una integración ni realiza la transferencia por sí
      mismo.
- [ ] Ajustar el [prompt propuesto](./binomia-prompt-agente-voz-poc.md) al
      mecanismo comprobado, al aviso de privacidad aprobado y a la política
      de atención fuera de horario para voz.
- [ ] Con un voluntario, comprobar las tres preguntas, solicitud anticipada
      de una persona, transferencia y qué información recibe el asesor.

## Privacidad y después de la PoC

- [ ] Confirmar fecha final de la PoC y calendarizar revisión y eliminación
      manual de datos de prueba **30 días después**, con los responsables
      acordados. No existe una eliminación automática programada.
- [ ] Confirmar accesos autorizados y alcance del aviso de prueba; no usar
      los datos para campañas sin autorización aplicable.
- [ ] Al finalizar, retirar accesos temporales y pausar lo que ya no se use;
      no eliminar datos ajenos ni historiales sin autorización.
- [ ] Consolidar con el socio resultados, ajustes, responsables y decisiones
      pendientes sobre Google, encuestas, aislamiento y reportes.

## Estado útil

- WhatsApp provisional: entrada y salida manual comprobadas.
- Fuera de horario: aviso activo y una prueba positiva; faltan casos límite.
- Motivo a nota: configurado y persistente, **pendiente prueba funcional**.
- Clasificación: una prueba A positiva; variantes posteriores pendientes.
- QA: habilitado y criterios guardados; análisis real pendiente.
- Telefonía: rango configurado; el responsable confirma respuesta IA y
  transferencia humana por PSTN y WhatsApp; ensayo conjunto pendiente.
- Cambios del acceso multi-tenant siguen separados de esta PoC y no forman
  parte de la puesta en marcha de estas pruebas.

Referencia de trabajo: [checklist original](./binomia-checklist-configuracion-poc.md).
Su encabezado y algunas secciones describen el estado anterior a las
configuraciones y desarrollos recientes.
