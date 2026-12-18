# Fase 11 · Medición prospectiva por partido

## Consulta para cualquier IA

En un clon actualizado de main con Node 22.12 o posterior, conserva la revisión y el estado del árbol de trabajo. Ejecuta en orden.

```sh
git rev-parse HEAD
git status --short
npm run monitor:status
npm run precision
npm run compare
```

`precision` es de solo lectura. Una lista de grupos vacía significa que falta evidencia. El informe A/B de fase 10 se obtiene con `compare` y usa otra muestra. No combinar ambos informes.

Para verificar código y conexiones ejecuta `npm test`, `npm run verify:real` y `npm run build`. La prueba de integración `npm run monitor -- --force` consulta las fuentes y calcula una vista previa sin guardar ni enviar mensajes. No usarla para reconstruir un partido anterior. El único escritor previsto es el monitor con `--apply` del flujo closing-capture en main. El horario y los cinco vetos se conservan.

## Qué se guarda

- Cada escaneo completo conserva la agenda en `data/shadow_health.jsonl` bajo `precisionEvents`. Consulta la NBA por día del este de EE. UU. El reloj de evaluación es UTC.
- `data/shadow_precision.jsonl` recibe las probabilidades del universo elegible, incluyendo mercados que no superaron el umbral comercial. Se requiere evidencia deportiva, identidad, inicio futuro y dos precios americanos del mismo proveedor ESPN. El dato de mercado es la probabilidad proporcional sin margen de la primera selección. Es una sola observación y no demuestra precio ejecutable, beneficio ni cierre.
- La clave de pre-v1 contiene evento, inicio programado, mercado y ventana. Se conserva la primera lectura de cada mercado por ventana. `first` corresponde a más de 90 minutos y hasta 24 horas. T90 corresponde a más de 30 y hasta 90, T30 a más de 10 y hasta 30, T10 a más de 0 y hasta 10. Consultar siempre `minutes`. El monitor reconsulta eventos próximos conocidos entre escaneos completos. La frecuencia y los retrasos de GitHub pueden dejar ventanas vacías. Nunca rellenarlas.
- NBA registra victoria local, hándicap local y total superior. Guarda ratings, horas entre partidos, rotación, minutos de titulares y cantidad de reportes de lesiones. Un reporte no implica una baja. El modelo base utiliza las probabilidades de posesiones previas a Platt. Los datos contextuales se guardan para análisis futuro, sin modificar pesos.
- NFL y NCAAF registran hándicap local y total superior. Solo se admiten hándicaps y totales de media unidad con ambos lados compatibles. Los totales requieren techo confirmado o viento observado en un pronóstico para la sede. Una sede neutral no hereda las coordenadas del local administrativo.
- El control experimental usa Gridiron, sin ventaja local en campo neutral, sin penalizaciones aprendidas ni EPA supuesto. La variante de defensa usa la media de las yardas ofensivas por jugada y las permitidas por el rival. Es una hipótesis de peso igual. Compara ambas con la misma semilla por evento y 10 000 simulaciones para el hándicap. El total usa la distribución analítica existente. Ninguna variante despacha alertas.
- Fútbol y MLB siguen sus controles de evidencia anteriores. Todavía no forman parte de pre-v1.

## Cómo evaluar

El siguiente flujo comprueba el paso de publicación de GitHub y conserva el comprobante en `data/shadow_publications.jsonl`. Se exige publicación anterior al inicio, incluido el margen de precisión del reloj. El monitor consulta el resumen de ESPN entre dos horas y siete días después del inicio. Guarda en `data/shadow_precision_results.jsonl` solo finales completos con los mismos identificadores de evento, local, visitante e inicio. Si se reprograma, el horario anterior no se liquida con el nuevo.

Informa revisión, registros, exclusiones y Brier por deporte, mercado y ventana. Menor error es mejor. Compara las mismas filas. No sumar los partidos de distintas ventanas o mercados como independientes. Para estudiar el efecto del tiempo, cruzar por evento y exigir también la misma línea, lado y casa. Las muestras de las ventanas pueden diferir. No declarar ganador, cambiar parámetros ni aumentar exposición a partir de resultados parciales. Un cambio de fórmula requiere otra versión y validación temporal independiente.
