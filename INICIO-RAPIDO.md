# Iniciar OmniAI Hub en Render

1. Descomprimí el proyecto y subí **su contenido** a un repositorio propio.
2. Creá una base PostgreSQL y copiá su URL, con SSL. Podés usar Neon.
3. En Render: **New → Blueprint** → conectá ese repositorio.
4. Completá `DATABASE_URL`. El archivo `render.yaml` genera la clave `OMNI_ADMIN_KEY`.
5. En Environment, agregá por lo menos una cuenta:

| Proveedor | Variable | Qué colocar |
| --- | --- | --- |
| Gemini | `GEMINI_SECURE_1PSID` y `GEMINI_SECURE_1PSIDTS` | Cookies propias de Gemini |
| Qwen OAuth | `QWEN_REFRESH_TOKEN` | Campo refresh_token de tu Qwen Code oauth_creds.json |
| Qwen web (anterior) | `QWEN_ACCOUNT_1` | Token de tu sesión de Qwen web |
| DeepSeek | `DEEPSEEK_DS_SESSION_ID` + `DEEPSEEK_USER_TOKEN` si lo exige | Cookie ds_session_id + userToken de DeepSeek |
| DeepSeek (anterior) | `DEEPSEEK_SESSION_JSON` | Contenido de tu session/session.json |

El `README.md` explica cómo obtenerlas y cómo conectar bridges externos. Los nombres corresponden a proveedores distintos: ds_session_id es de DeepSeek; refresh_token OAuth es de Qwen Code. La cookie sola puede no alcanzar. Si Qwen OAuth no ofrece catálogo, definí QWEN_OAUTH_MODELS con los IDs de tu cuenta. Conservá OMNI_ADMIN_KEY para poder descifrar el estado de renovación guardado en la base.

6. Guardá y desplegá. En la web, pulsá **Conectar consola** e ingresá el valor de `OMNI_ADMIN_KEY` que figura en Render.
7. En **Claves API**, creá una para tu proyecto. En **Playground**, actualizá modelos y enviá tu mensaje.

Para conectarlo a tu bot/app:

- URL base: `https://TU-SERVICIO.onrender.com/v1`
- Clave: la que creaste, con prefijo `omni_live_`
- Modelo: un ID devuelto por `/v1/models`, incluido `gemini/`, `qwen/` o `deepseek/`.

Esta primera versión ofrece chat de texto y streaming. No admite herramientas de agente ni archivos. Tu cuenta y sesión de cada proveedor deben estar vigentes.

Render despliega desde repositorio o imagen Docker, no subiendo este ZIP directamente. El paquete no se ha publicado en tu cuenta. Consultá `VALIDACION.md` para ver qué fue probado.
