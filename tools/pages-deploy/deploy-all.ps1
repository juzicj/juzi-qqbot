$ErrorActionPreference='Stop'
$k='C:\Users\20758\.workbuddy\tools\id_ed25519'
$h='root@121.41.92.88'
$w=Split-Path $PSScriptRoot -Parent
$dep=Join-Path $env:TEMP 'pagecraft-dep'
if (Test-Path $dep) { Remove-Item -Recurse -Force $dep }
New-Item -ItemType Directory -Force -Path (Join-Path $dep 'mantine-landing'),(Join-Path $dep 'mantine-docs'),(Join-Path $dep 'dashboard') | Out-Null
Copy-Item (Join-Path $w 'v12\index.html') (Join-Path $dep 'landing-index.html') -Force
Copy-Item (Join-Path $w 'v12\basecoat-sera.html') (Join-Path $dep 'landing-basecoat.html') -Force
Copy-Item (Join-Path $w 'v10\index.html') (Join-Path $dep 'landing-hand.html') -Force
Copy-Item (Join-Path $w 'mantine-landing\dist\index.html') (Join-Path $dep 'mantine-landing\index.html') -Force
Copy-Item (Join-Path $w 'mantine-landing\dist\assets') (Join-Path $dep 'mantine-landing\assets') -Recurse -Force
Copy-Item (Join-Path $w 'mantine-docs\dist\index.html') (Join-Path $dep 'mantine-docs\index.html') -Force
Copy-Item (Join-Path $w 'mantine-docs\dist\assets') (Join-Path $dep 'mantine-docs\assets') -Recurse -Force
Copy-Item (Join-Path $w 'dashboard\dist\index.html') (Join-Path $dep 'dashboard\index.html') -Force
Copy-Item (Join-Path $w 'dashboard\dist\assets') (Join-Path $dep 'dashboard\assets') -Recurse -Force
ssh -i $k -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=20 $h 'rm -rf /tmp/dep && mkdir -p /tmp/dep'
scp -r -i $k -o BatchMode=yes -o StrictHostKeyChecking=no (Join-Path $dep '*') ($h + ':/tmp/dep/')
scp -i $k -o BatchMode=yes -o StrictHostKeyChecking=no (Join-Path $PSScriptRoot 'deploy-all.sh') ($h + ':/tmp/deploy-all.sh')
ssh -i $k -o BatchMode=yes -o StrictHostKeyChecking=no $h 'bash /tmp/deploy-all.sh'