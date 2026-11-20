# cli/vm-agent.ps1 — agente guest del job server (cli/vm-job-server.py).
# Corre dentro de la VM Windows: pollea /poll cada 400ms, ejecuta el cmd
# recibido por cmd /c y POSTea la salida a /result. La plantilla se
# sirve con __VM__/__PORT__ sustituidos por el server.
$h='http://10.0.2.2:__PORT__'
$vm='__VM__'
# PS decodifica la stdout de procesos hijo con [Console]::OutputEncoding;
# sin UTF-8 un '→' emitido por el probe llega mojibake ('ÔåÆ').
[Console]::OutputEncoding = [Text.Encoding]::UTF8
while($true){
  try{
    $j=irm "$h/poll?vm=$vm" -TimeoutSec 5
    if($j.id){
      try{ $o=& cmd /c ($j.cmd+' 2>&1') | Out-String }
      catch{ $o=$_.Exception.Message }
      try{
        # out como UTF8→base64: un cuerpo crudo con tildes/JSON grande
        # pierde el POST entero en algunos guests (job <pending> eterno).
        $b64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$o))
        irm -Method Post -Uri "$h/result" -ContentType 'application/json' -Body (@{vm=$vm;id=$j.id;out_b64=$b64}|ConvertTo-Json -Compress) | Out-Null
      }catch{}
    }
  }catch{}
  sleep -Milliseconds 400
}
