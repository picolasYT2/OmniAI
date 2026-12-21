# Vértice API

Pasarela de chat compatible con OpenAI para GPT, Gemini y otros modelos. Código de Picolas. Requiere Node.js 22 o posterior.

## Proveedores

| ID o prefijo | Proxy | URL de ejemplo | Variable de clave interna |
| --- | --- | --- | --- |
| `gpt6` | [ChatGPT Proxy](https://github.com/lordmacu/chatgpt-proxy) | `https://chatgpt-proxy-chi-five.vercel.app/v1` | Opcional (`GPT_API_KEY`) |
| `gemini/` | [Gemini Web Proxy](https://github.com/Avasz/gemini-web-to-openai-proxy) | `http://127.0.0.1:8085/v1` | `GEMINI_API_KEY` |
| `nvidia/nemotron3-omni-30b` | OVHcloud AI Endpoints | `https://oai.endpoints.kepler.ai.cloud.ovh.net/v1` | Opcional (`OVH_AI_ENDPOINTS_ACCESS_TOKEN`) |

El catálogo muestra `gpt6` cuando el proxy anuncia `gpt-6`. Gemini se conecta en modo invitado y el catálogo oculta los modelos que el proxy declara inaccesibles. El endpoint identifica el modelo servido en el campo `model` de la respuesta. `/v1/providers` comprueba el catálogo y `npm run smoke` prueba el chat para cada modelo publicado.

## Inicio local

```bash
cp .env.example .env
npm start
```

La API de Vértice es pública. Los clientes usan `http://127.0.0.1:8787/v1` y pueden omitir `Authorization`. Si un SDK exige configurar una clave, podés usar un texto cualquiera. Las claves de los proxies, cuando hacen falta, quedan en el servidor.

En el navegador, visitá `http://127.0.0.1:8787/` y elegí **Abrir chat** para entrar al playground. También está disponible directamente en `/playground`. El historial de conversaciones se guarda en ese navegador.

## Work

El selector **Chat / Work** abre un espacio de tareas. Work usa [Pi Agent Core](https://github.com/badlogic/pi-mono/tree/main/packages/agent) para ejecutar herramientas de lectura, creación y edición en un espacio privado. Se pueden adjuntar archivos UTF-8 y descargar los resultados por separado o como ZIP. El acceso queda guardado en el navegador.

El servidor toma la tarea después de responder HTTP 202 y continúa aunque se cierre la pestaña. SQLite guarda los archivos después de cada cambio. Render Free usa un disco temporal que puede perderse al suspender, reiniciar o redeplegar la instancia. Si instalás Vértice en un servidor con almacenamiento persistente, configurá `WORK_DB_PATH` dentro de ese volumen. Cada tarea individual dura hasta seis minutos y se puede continuar con los archivos guardados.

Las herramientas de Work solo operan sobre los archivos del espacio. Al leer un adjunto, el agente comparte su contenido con el proveedor del modelo seleccionado para resolver la tarea.

| Método | Ruta | Función |
| --- | --- | --- |
| GET | `/health` | Salud del proceso, sin autenticación |
| GET | `/v1/models` | Catálogo de los proxies configurados |
| GET | `/v1/providers` | Estado del catálogo por proveedor |
| POST | `/v1/chat/completions` | Chat JSON o SSE con `"stream": true` |

```bash
curl http://127.0.0.1:8787/v1/models

curl http://127.0.0.1:8787/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt6","messages":[{"role":"user","content":"Respondé solamente PONG."}]}'
```

El comando `npm run smoke` ya lee el archivo `.env`. Podés verificar un modelo específico con `npm run smoke -- gpt6` y probar SSE agregando `--stream`.

## Render

`render.yaml` define un Web Service en el plan **Free** para la pasarela. Los proveedores configurados tienen que estar accesibles desde Render, en servicios accesibles por HTTP. En Render, `127.0.0.1` apunta a la propia instancia. Configurá las URLs completas con `/v1` y las claves de los proxies en **Environment**. Si un proveedor queda sin URL, `/v1/providers` lo indica como `disabled`.

Para probar el despliegue con los proxies ya configurados, ejecutá `VERTICE_URL=https://tu-servicio.onrender.com npm run smoke`.

### Gemini invitado y NoTrack

Gemini usa el proxy web en modo invitado. Solo admite texto. Las solicitudes
con una parte `image_url` reciben HTTP 400.

`NOTRACK_API_KEY` habilita `notrack/notrack-uncensored` mediante la API oficial
de NoTrack. Configurala solo en un despliegue que cumpla sus condiciones de
acceso. Sin la clave, NoTrack no figura en el catálogo.
 
### Rutas gratuitas de xKiro y Token Harbor

Guardá `XKIRO_API_KEY` y `TOKENHARBOR_API_KEY` como secretos del backend.
Vértice usa el catálogo de chat de cada proveedor y conserva el ID original.
xKiro requiere el nivel gratuito y precios de texto en cero. Token Harbor
requiere el sufijo `:free`. Al iniciar, el backend prueba ambas modalidades
de respuesta y publica únicamente los modelos que devuelven texto en las dos.
`/v1/providers` informa el resultado de las pruebas. El uso está sujeto a las
cuotas gratuitas de cada cuenta.

### Catálogo gratuito de Free.ai

Guardá `FREE_AI_API_KEY` como secreto de Render. Vértice comprueba los modelos
de chat propios que el catálogo de Free.ai anuncia con precio cero. Se publican
con el prefijo `freeai/` después de una respuesta de prueba en ambos modos.
La generación consume la cuota gratuita de la cuenta.


### Respaldo de credenciales y prueba del catálogo

Cada proveedor gratuito admite una segunda clave en la variable de entorno
con sufijo `_BACKUP`. Por ejemplo, junto a `TOKENHARBOR_API_KEY` se puede
configurar `TOKENHARBOR_API_KEY_BACKUP`. El servidor prueba cada clave por
separado y, si falla la ruta principal, intenta con las rutas verificadas del
mismo modelo. `/v1/providers` muestra el estado de cada credencial sin su valor.

En `/dashboard`, **Probar todos los modelos** envía una solicitud de texto a
cada modelo del catálogo. La prueba es compartida entre visitantes y el
resultado se vuelve a usar durante 15 minutos. Las solicitudes de diagnóstico
no se suman a las métricas de tráfico de chat o Work.

### Dahl Inference

`DAHL_API_KEY` se guarda exclusivamente en Render. Su catálogo de texto
usa solo los IDs exactos certificados por las pruebas de respuesta y streaming.
Antes de publicar rutas se consulta `/tokens/current`: si la clave no tiene
tokens asignados, se ocultan todas sus rutas y el administrador ve el motivo.
Dahl usa créditos asignados manualmente; Vértice nunca compra ni asigna créditos.
El saldo se vuelve a consultar cada minuto al hacer peticiones y durante las
verificaciones periódicas. El catálogo gratuito no incluye modelos Qwen.
