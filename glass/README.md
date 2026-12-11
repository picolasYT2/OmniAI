# OmniAI Hub · Glass

Chat y API compatibles con OpenAI, creados por Picolas. Los modelos se consultan en modo invitado. Las claves que emite OmniAI autorizan el uso de la API del hub.

| Integración | Selección del modelo |
| --- | --- |
| Gemini | Avasz / HanaokaYuzu, proxy local en modo invitado forzado |
| ChatGPT | ChatGPT Proxy de lordmacu, catálogo público de invitados. Se prefiere GPT-6 cuando figura en el catálogo. La web distingue un ID declarado por el proxy de un modelo confirmado |
| Claude | `claude` prueba los modelos Claude gratuitos del catálogo en vivo de Duck.ai y devuelve el ID reportado. Los IDs anteriores `claude-haiku` y `claude-haiku-5.5` siguen funcionando como alias. |
| Duck.ai | El catálogo muestra los modelos anunciados por Duck.ai y su plan. Los modelos gratuitos tienen ID `duck/<id-del-modelo>`; OmniAI usa el catálogo en vivo cuando está disponible y el último catálogo registrado durante una caída. Duck.ai aplica sus límites y permisos al procesar cada consulta. |
| DeepSeek | DeepSeek V4.1 Flash por OVHcloud AI Endpoints, sin credenciales. Si el servicio limita el acceso anónimo, aparece el error en la web |
| Nemotron | Nemotron 3.5 Lightning por Kilo Gateway, variante pública gratuita |

FreeSeek reserva su acceso gratuito para evaluación personal. Sus términos excluyen usarlo como backend de un servicio, por lo que esta instancia utiliza OVHcloud para DeepSeek.

## Desplegar y probar

Construí ambos servicios Docker con el contexto en la raíz del repositorio. Usá `glass/render.yaml` para Render. La web usa `GLASS_DATABASE_URL` para conservar hashes de claves y cuotas en PostgreSQL, y `GLASS_IP_SALT` para proteger las IP. `DUCKAPI_URL` conecta al servicio backend DuckAPI, protegido por un secreto interno compartido. En el hub se llama `DUCKAPI_KEY` y en DuckAPI `DUCKAI_API_KEY`. Ese secreto protege un servicio de OmniAI y no es una credencial de Duck.ai.

Para desarrollo local ejecutá `cd glass`, `python -m pip install -r requirements.txt` y `python -m uvicorn hub:app --port 8000 --no-proxy-headers`. Para correr Gemini en modo invitado construí la imagen con `docker build -f glass/Dockerfile -t omniai-glass .` y ejecutá `docker run --rm -p 10000:10000 omniai-glass`.

## API

Generá una clave desde la web y enviala como `Authorization: Bearer TU_CLAVE` a `GET /v1/models` y `POST /v1/chat/completions`. Usá el ID de catálogo en `model` y mensajes de texto en `messages`. En las respuestas, `x_omniai` indica el proveedor, el ID reportado y si el modelo se pudo verificar. La opción `stream: true` devuelve SSE tras recibir y comprobar la respuesta completa.

Cada IP tiene un máximo de 5.000 solicitudes diarias compartido entre las rutas de la API, el chat web, los estados y la emisión de claves. Cada clave permite 250 consultas de chat al día. El chat web permite 50 consultas y el emisor 10 claves diarias por IP. El reinicio es a medianoche UTC. Los proveedores de invitados aplican sus propios límites. La web muestra los errores de los proveedores y solo marca un modelo disponible tras una respuesta de inferencia. Los textos se comparten con el proveedor elegido.
