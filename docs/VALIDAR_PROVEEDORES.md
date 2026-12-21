# Comprobación de Bzzoiro y OddsPapi

Es una prueba de lectura. Los resultados no alimentan el modelo, el historial ni las alertas.

1. Configurar `BZZOIRO_API_KEY` y `ODDSPAPI_API_KEY` solo en Production de Vercel. Nunca imprimir las URL de OddsPapi, las respuestas ni los errores del cliente. La cuenta devuelve la propia clave.
2. Ejecutar `npm test`, `npm run verify:real` y `npm run build`. Verificar que el comando de construcción en Vercel es `npm run build` y que expone las variables de sistema de Git.
3. Con autorización para desplegar, usar un commit en main cuyo título comience exactamente con `[check-providers]`. El postbuild consulta los proveedores una vez por compilación marcada. Repetir ese despliegue puede gastar otra consulta.
4. Verificar el SHA en `/api/version` y consultar `/provider-check.json` en el mismo despliegue. Comprobar la fecha UTC. El archivo estático desaparece en la próxima compilación sin marca. Si falta, verificar el registro del postbuild y la rama antes de diagnosticar las claves.
5. Registrar únicamente estado y conteos. Un 401 o 403 requiere revisar credenciales y permisos. Ante 429 esperar a la renovación. Los errores de red o formato no demuestran suspensión.

## Lectura de la muestra

- [Bzzoiro](https://sports.bzzoiro.com/docs/football/events/) consulta hasta tres partidos terminados. Comprueba datos de ambos lados. Solo acepta xG si las marcas del evento y de ambos equipos son explícitamente falsas. Conserva ceros y evalúa córners aparte. Un evento válido por liga no garantiza cobertura.
- [OddsPapi](https://oddspapi.io/docs/get-account) comprueba la suscripción activa. Con permiso para fútbol y saldo superior a diez pide una sola muestra de Premier League, por orden de preferencia Pinnacle con retraso, Pinnacle o Bet365. Un resultado vacío deja la cobertura pendiente. El conteo de mercados completos no garantiza frescura suficiente para apostar.
- Antes de reemplazar API-Sports, validar identidad, horarios y muestras por liga y proveedor. Probar la captura experimental de precios con hora, casa, línea y selección. Mantener los datos originales de los proveedores fuera del repositorio público. No completar huecos con precios posteriores.
