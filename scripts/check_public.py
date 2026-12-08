"""Send one real diagnostic prompt per provider; never loads app credentials."""
import asyncio
import hashlib
from pathlib import Path
import sys
import httpx

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app.providers import ProviderError
from app.public_providers import PublicProviders, MODELS
from app.horde import Horde

async def main():
    async with httpx.AsyncClient(follow_redirects=False) as http:
        public=PublicProviders(http,30)
        async def chat(key):
            try:
                text=''.join([s async for s in public.stream_one(key,{'messages':[{'role':'user','content':'Reply with exactly OK.'}]})])
                print(key, 'OK',len(text),flush=True)
            except ProviderError as e:
                print(key,e.code,e.message,flush=True)
        async def image():
            horde=Horde(http)
            try:
                key=await horde.submit('probe','Simple blue circle on a plain white background, flat geometric illustration')
                for _ in range(22):
                    state=await horde.check('probe',key)
                    if state.get('done'):
                        if not horde.get('probe',key).image:
                            print('AI Horde:',state.get('error'),flush=True)
                        else:
                            data,mime=horde.get('probe',key).image
                            ext={'image/webp':'webp','image/jpeg':'jpg','image/png':'png'}[mime]
                            Path('horde-probe.'+ext).write_bytes(data)
                            print('AI Horde: final',mime,len(data),hashlib.sha256(data).hexdigest(),flush=True)
                        return
                    if not _%4:
                        print('AI Horde: cola',state.get('queue_position'),'espera',state.get('wait_time'),flush=True)
                    await asyncio.sleep(5)
                print('AI Horde: en cola, imagen final no verificada.',flush=True)
            except ProviderError as e:
                print('AI Horde:',e.code,e.message,flush=True)
        await image() if '--image-only' in sys.argv else await asyncio.gather(*(chat(k) for k in MODELS),image())

if __name__=='__main__':
    asyncio.run(main())
