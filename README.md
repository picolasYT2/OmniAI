# OmniAI Hub

**Una API para modelos de chat e imágenes. Creado por Picolas.**

Web adaptable al celular, playground con streaming, catálogo de modelos, claves por proyecto, límites por minuto/día y métricas reales. API REST con el formato de OpenAI Chat Completions para conectar bots, apps y herramientas.

El playground incluye el modo **Automático**, proveedores de acceso público y una cola de imágenes con AI Horde. Consultá la [guía de proveedores públicos](PUBLIC-PROVIDERS.md) para ver el estado, los modelos y cómo repetir las pruebas.

Desde **Crear cuenta gratis** se puede usar el Playground y emitir hasta cinco claves `omni_live_` para proyectos. Cada cuenta comparte 5 solicitudes de chat por minuto y 50 por día UTC entre el Playground y sus claves. Las cuentas gratuitas solo usan los proveedores públicos; no acceden a las conexiones privadas de la instancia. La contraseña se guarda con scrypt y sal aleatoria; la clave completa se muestra una sola vez. Conservá tu contraseña: esta versión no recupera cuentas por correo. El acceso anterior por clave y el panel del administrador siguen disponibles desde **Ingresar → Usar una clave**.

## Desplegar en Render

El proyecto incluye `Dockerfile` y `render.yaml`. Es un único Web Service: Python sirve la web/API y arranca qwen2API en un puerto interno cuando existe `QWEN_ACCOUNT_1`.

1. Descomprimí el ZIP. Subí **el contenido** a un repositorio tuyo de GitHub/GitLab/Bitbucket. La carpeta que contiene `Dockerfile` y `render.yaml` debe ser la raíz elegida en Render. Render no recibe este ZIP directamente como código fuente.
2. Creá una base PostgreSQL (por ejemplo Neon) y copiá su URL de conexión con SSL. En Render, seleccioná **New → Blueprint**, conectá el repositorio y usá `render.yaml`.
3. Completá `DATABASE_URL` con la URL de PostgreSQL. El Blueprint genera `OMNI_ADMIN_KEY`: copiá su valor desde Environment después de crear el servicio. Nunca lo publiques.
4. Guardá y desplegá. Los proveedores públicos no requieren variables de entorno propias.
5. Abrí tu URL de Render. Pulsá **Conectar consola** e ingresá `OMNI_ADMIN_KEY`.
6. Entrá a **Claves API**, creá una clave para tu proyecto y copiala. En **Playground**, actualizá los modelos y enviá tu primera consulta.

También se puede crear un **Web Service → Docker** manualmente. Usá `/healthz` como health check y definí `OMNI_ADMIN_KEY` (al menos 32 caracteres) y `DATABASE_URL`. No hace falta un Build Command ni Start Command: los define Docker. El servidor escucha en `0.0.0.0:$PORT`.

El Blueprint declara plan Free. Sus límites de suspensión y memoria siguen aplicándose. No se promete disponibilidad continua; para tráfico sostenido evaluá el plan adecuado en Render. El primer build compila qwen2API y puede tardar. No incluye Chromium: se utilizan sesiones que ya hayas iniciado, sin ventanas de login en Render.

## Conectar proveedores con sesión (opcional)

Estos proyectos son adaptadores **no oficiales de las webs**, no las APIs comerciales. No vienen con cuentas ni acceso preconfigurado. Necesitan tus propias sesiones y están sujetos a sus límites, expiraciones y cambios de protocolo. Conectar una cuenta no garantiza que una inferencia sea aceptada. No hay respuesta ficticia de respaldo.

### Gemini — HanaokaYuzu/Gemini-API

Se incluye una copia de su código con licencia AGPL-3.0. Usa `GeminiClient` directamente.

1. Iniciá sesión en tu cuenta en https://gemini.google.com/.
2. Seguí las instrucciones de autenticación del [repositorio](https://github.com/HanaokaYuzu/Gemini-API#authentication) para obtener tus cookies `__Secure-1PSID` y `__Secure-1PSIDTS`.
3. En Environment de Render definí:

```dotenv
GEMINI_SECURE_1PSID=valor_de___Secure-1PSID
GEMINI_SECURE_1PSIDTS=valor_de___Secure-1PSIDTS
```

Se consultan los modelos disponibles en tu cuenta, sin fijar una lista antigua. El cliente intenta refrescar las cookies durante la ejecución. Después de un reinicio o una expiración puede ser necesario actualizar los valores de Render. Cookies y archivos temporales del cliente no se guardan en PostgreSQL.

### Qwen OAuth — refresh_token

La opción nueva usa **`QWEN_REFRESH_TOKEN`**, del flujo OAuth de [Qwen Code](https://github.com/QwenLM/qwen-code), en lugar de copiar un token de acceso de corta duración. No es una cookie de DeepSeek. No se acepta cualquier valor llamado `refresh_token` de otro flujo.

1. Iniciá sesión en Qwen Code con tu propia cuenta mediante su comando `/auth`.
2. Abrí el archivo de credenciales creado por Qwen Code: Windows `%USERPROFILE%\.qwen\oauth_creds.json`; Linux/macOS `~/.qwen/oauth_creds.json`.
3. Copiá únicamente el campo `refresh_token` y agregalo en Render como `QWEN_REFRESH_TOKEN`.
4. Dejá `QWEN_BASE_URL` vacío para usar OAuth. Si está definido, tiene prioridad. OAuth tiene prioridad sobre el bridge interno `QWEN_ACCOUNT_1`.

OmniAI intercambia esa credencial en `https://chat.qwen.ai/api/v1/oauth2/token`, usa el access token solo en los dominios de Qwen/DashScope admitidos y renueva antes del vencimiento. Un 401 de chat permite un único reintento antes de recibir texto; no se repiten respuestas parciales. Las rotaciones se guardan cifradas con Fernet en la misma base de datos, usando una clave derivada de `OMNI_ADMIN_KEY`. Conservá esa clave admin entre despliegues: si la cambiás, necesitás una nueva sesión OAuth para regenerar el estado cifrado. El despliegue previsto sigue siendo un solo proceso/instancia; no coordina rotaciones OAuth entre réplicas.

Se intenta consultar `/models` del recurso OAuth. Si tu plan no ofrece ese endpoint, configurá `QWEN_OAUTH_MODELS` con los IDs reales de tu cuenta, separados por comas. Esos modelos se muestran como configurados; no se inventa una lista ni se garantiza acceso a los modelos de la web. OAuth y Qwen web son servicios con cuotas y catálogos distintos.

### Qwen — YuJunZhiXue/qwen2API

El Dockerfile descarga y compila una revisión fija del backend Go del repositorio. Se adapta su escucha para usar únicamente `127.0.0.1:7861`, y la API pública de OmniAI se conecta a él con una clave interna aleatoria. No se expone su panel de administración.

1. Usá una cuenta propia iniciada en https://chat.qwen.ai/ y obtené el token de esa sesión siguiendo las instrucciones del proyecto upstream.
2. Configurá `QWEN_ACCOUNT_1=TU_TOKEN`. El formato upstream también acepta `token;email-opcional;password-opcional`; para esta integración alcanza el token, sin contraseña.
3. Podés agregar `QWEN_ACCOUNT_2`, etc. Guardá los cambios y redesplegá.

Se consulta `/v1/models` del bridge para mostrar sus identificadores actuales. El catálogo que publica un bridge no confirma que todos los modelos funcionen para tu cuenta.

Si ya alojás qwen2API, podés evitar el proceso interno definiendo:

```dotenv
QWEN_BASE_URL=https://tu-qwen.example/v1
QWEN_UPSTREAM_KEY=clave_del_bridge
```

La configuración externa tiene prioridad sobre `QWEN_ACCOUNT_1`. Su dirección debe ser accesible desde Render y controlada por vos.

### DeepSeek — ds_session_id y userToken

La opción nueva evita tener que generar `session.json` con Playwright. Usa **`DEEPSEEK_DS_SESSION_ID`**, que corresponde a la cookie `ds_session_id` de **DeepSeek**, no de Qwen.

1. En tu computadora, iniciá sesión en `https://chat.deepseek.com`.
2. F12 → Application → Cookies → dominio de DeepSeek → copiá el valor de `ds_session_id`, sin `ds_session_id=`.
3. Pegalo en Render como `DEEPSEEK_DS_SESSION_ID`.
4. Si DeepSeek exige también autorización Bearer, F12 → Application → Local Storage → copiá `userToken` (el valor interno o el JSON con campo `value`) a `DEEPSEEK_USER_TOKEN`.
5. Si tu sesión necesita más cookies, copiá su encabezado Cookie a `DEEPSEEK_COOKIES`. Podés indicar el User-Agent de esa sesión en `DEEPSEEK_USER_AGENT`.

```dotenv
DEEPSEEK_DS_SESSION_ID=VALOR_DE_TU_COOKIE
DEEPSEEK_USER_TOKEN=VALOR_DE_TU_USERTOKEN
# Opcionales, según tu sesión:
DEEPSEEK_COOKIES=
DEEPSEEK_USER_AGENT=
```

La app consulta `/api/v0/users/current` con esas credenciales y exige un resultado válido con token. **La cookie sola puede no alcanzar**: si el proveedor exige userToken o una verificación adicional, se informa el error y no se marca la sesión como válida. Nunca se usa el valor de la cookie como si fuera un Bearer. Se cachea el token derivado durante 15 minutos y se permite una renovación tras un error de autenticación antes de emitir texto. No se automatizan verificaciones interactivas. No hay una implementación de OAuth refresh_token para DeepSeek en este adaptador.

Prioridad: `DEEPSEEK_BASE_URL` → credenciales simplificadas → `DEEPSEEK_SESSION_JSON`. Los métodos anteriores siguen disponibles. Si hay credenciales simplificadas definidas pero incorrectas, se informa el fallo; no se cambia silenciosamente de cuenta.

#### Método anterior: archivo de sesión

Se conserva el cliente upstream MIT y su módulo WASM. Para usar el método anterior, dejá vacías las credenciales simplificadas y proporcioná `DEEPSEEK_SESSION_JSON`.

En tu computadora, con Python 3.11+:

```bash
cd vendor/deepseek
python -m venv .venv
# Activá el entorno: Windows: .venv\Scripts\activate
# Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
playwright install chromium
python -m deepseek.auth
```

Iniciá sesión manualmente en la ventana que se abre. Luego tomá el **contenido completo** de `session/session.json` y pegalo como valor de `DEEPSEEK_SESSION_JSON` en Environment de Render. El JSON conserva sus campos `token`, `cookies`, `user_agent` y `captured_at`.

No subas ese archivo al repositorio. El perfil del navegador queda en tu computadora. En esta integración no se exporta ese perfil: cuando la sesión deje de ser válida, volvé a ejecutar el login y reemplazá la variable de Render. La sesión puede ser rechazada si el proveedor requiere otra verificación o cambia la IP. El error se informa; no se saltea esa situación.

Los identificadores upstream de esta revisión son `deepseek-chat` y `deepseek-expert`. La interfaz los marca como **sesión configurada**, sin afirmar que se probó una inferencia.

También admite un bridge propio existente:

```dotenv
DEEPSEEK_BASE_URL=https://tu-deepseek.example/v1
DEEPSEEK_UPSTREAM_KEY=clave_si_tu_bridge_la_requiere
```

## Utilizar la API

La URL base es `https://TU-SERVICIO.onrender.com/v1`. Autenticación: `Authorization: Bearer omni_live_...`.

Primero consultá `GET /v1/models` y elegí un identificador real. Los IDs incluyen el prefijo: `gemini/...`, `qwen/...` o `deepseek/...`.

```bash
curl https://TU-SERVICIO.onrender.com/v1/chat/completions \
  -H "Authorization: Bearer TU_CLAVE" \
  -H "Content-Type: application/json" \
  -d '{"model":"deepseek/deepseek-chat","messages":[{"role":"user","content":"Hola, explicame qué es una API"}]}'
```

Para streaming agregá `"stream":true` y usá `curl -N`. Los eventos siguen el formato Chat Completion Chunks y terminan en `[DONE]`. Un error después de iniciar el stream llega como un evento `error`: no se emite un falso `finish_reason: stop`.

```javascript
// npm install openai
import OpenAI from 'openai';
const client = new OpenAI({
  baseURL: 'https://TU-SERVICIO.onrender.com/v1',
  apiKey: process.env.OMNI_API_KEY,
});
const response = await client.chat.completions.create({
  model: 'deepseek/deepseek-chat',
  messages: [{role:'user',content:'Dame una idea para un bot'}],
});
console.log(response.choices[0].message.content);
```

```python
# pip install openai
import os
from openai import OpenAI
client = OpenAI(base_url='https://TU-SERVICIO.onrender.com/v1', api_key=os.environ['OMNI_API_KEY'])
response = client.chat.completions.create(
    model='deepseek/deepseek-chat',
    messages=[{'role':'user','content':'Dame una idea para un bot'}],
)
print(response.choices[0].message.content)
```

Usá las claves de proyecto en el servidor de tus aplicaciones. Para Soluna u otro cliente compatible, configurá esta URL base y una clave OmniAI. Esta versión no ofrece herramientas de agente.

### Alcance de compatibilidad

- Texto con roles `system`, `user`, `assistant`, historial reenviado por el cliente y streaming SSE.
- Gemini y DeepSeek serializan los mensajes como una transcripción de texto en una conversación nueva por solicitud. Los roles no tienen separación nativa garantizada ni se reutilizan IDs de conversación entre claves. El playground conserva el historial solo en memoria.
- Qwen recibe los mensajes en el protocolo Chat Completions de qwen2API.
- No implementa `tools`, `tool_calls`, imágenes, archivos, embeddings, Responses API ni todos los parámetros de OpenAI. Los parámetros desconocidos se rechazan; no se ignoran silenciosamente.
- Gemini web rechaza `temperature`, `max_tokens`, `thinking` y `search`. DeepSeek directo rechaza `temperature` y `max_tokens`, y admite `thinking`/`search` como extras upstream. Qwen y DeepSeek externo reenvían los parámetros admitidos al bridge; su efecto depende de ese servidor.
- No se inventan tokens ni costos. `usage` se omite porque estas webs no devuelven mediciones fiables.
- Los nombres comerciales/versión reales corresponden al catálogo de cada cuenta o al upstream, no al nombre del sitio.

## Datos y seguridad de operación

`DATABASE_URL` mantiene claves, métricas y el estado OAuth cifrado en PostgreSQL, por ejemplo Neon. En Render es obligatoria por defecto para que un redeploy no elimine claves. SQLite queda disponible para desarrollo local. No se incluyen credenciales reales en el ZIP.

Las claves de proyecto se muestran una vez y se guardan como hashes SHA-256 de tokens aleatorios de alta entropía. El panel usa autenticación Bearer; el token vive en memoria de la pestaña, sin localStorage ni cookies. La clave de administración se mantiene en Environment de Render. No se guardan prompts ni respuestas en la base principal. Las métricas incluyen ID de clave, modelo, inicio, estado y duración durante 30 días. El estado de renovación OAuth se guarda en otra tabla, cifrado con una clave derivada de OMNI_ADMIN_KEY. Los proveedores/bridges tienen su propio historial y registros; el backend Qwen upstream puede escribir artefactos en `data/qwen` y `data/qwen-logs` del contenedor. Usá cuentas y claves para proyectos de confianza.

Los límites por minuto y día UTC se contabilizan antes de generar, incluidos los intentos fallidos. PostgreSQL bloquea por clave para coordinar esas cuotas entre instancias. El tope de concurrencia corresponde a cada proceso; Gemini y DeepSeek directo serializan solicitudes por cuenta. El despliegue incluido usa un único worker. Existe timeout configurable y heartbeats SSE. Los clientes deben manejar cancelaciones, errores y límites del proveedor.

Por defecto la web y API funcionan desde el mismo origen; clientes de servidor como bots/cURL no requieren CORS. Si una web externa llama a la API, especificá su origen exacto en `CORS_ORIGINS`, separado por comas. No publiques las claves en JavaScript de acceso público.

## Desarrollo local

```bash
python -m venv .venv
# Activá el entorno
pip install -r requirements.txt
# Copiá .env.example a .env y completá OMNI_ADMIN_KEY
python run.py
```

Abrí http://localhost:10000. Qwen interno se compila dentro de Docker; en Python local usá `QWEN_BASE_URL` o el contenedor completo:

```bash
docker build -t omni-ai-hub .
docker run --env-file .env -p 10000:10000 -v omni-data:/app/data omni-ai-hub
```

El paquete no abre puertos ni despliega nada automáticamente en tu cuenta. Para ver una respuesta real hace falta configurar un proveedor.

## Verificación

```bash
pip install -r requirements-dev.txt
python -m pytest -q
```

Las pruebas cubren acceso, permisos admin, hashes, revocación, cuotas persistentes, aislamiento de métricas, historial, SSE correcto, errores parciales, timeout, tamaño del cuerpo, CORS y el adaptador HTTP con un servidor simulado. No reemplazan pruebas de inferencia con cuentas reales. Consultá `VALIDACION.md` para el resultado de esta entrega.

## Créditos y licencias

- Autor de OmniAI Hub: **Picolas**. Código propio: AGPL-3.0; ver `LICENSE`.
- [HanaokaYuzu/Gemini-API](https://github.com/HanaokaYuzu/Gemini-API): código y licencia preservados en `vendor/gemini`.
- [sums001/Deepseek-API](https://github.com/sums001/Deepseek-API): código MIT y licencia preservados en `vendor/deepseek`.
- [YuJunZhiXue/qwen2API](https://github.com/YuJunZhiXue/qwen2API): backend descargado durante el build. La revisión inspeccionada no incluye un archivo LICENSE; este proyecto no le atribuye una licencia. Revisá los permisos upstream antes de redistribuir su código/binario.

Las revisiones exactas están en `vendor/sources.json`. Qwen recibe únicamente una adaptación del bind a localhost. Gemini y DeepSeek se incluyen sin modificar. El manejo nuevo de credenciales está en `app/session_auth.py`; no se modifica el código de los proveedores. El protocolo OAuth se implementó siguiendo el código de Qwen Code (QwenLM/qwen-code, `packages/core/src/qwen/qwenOAuth2.ts`), sin copiar su implementación. El Dockerfile genera `/source.zip` con el código de esta versión para que esté disponible desde la web, incluyendo el backend Qwen usado en la imagen.
