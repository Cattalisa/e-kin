$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $PSScriptRoot
$envPath = Join-Path $projectDir '.env'
if (Test-Path -LiteralPath $envPath) {
    Write-Host '.env sudah ada. Gunakan konfigurasi tersebut atau ubah dengan editor lokal.'
    return
}

$config = [IO.File]::ReadAllText((Join-Path $projectDir '.env.example'))
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try {
    $keys = @('DB_PASSWORD', 'REDIS_PASSWORD', 'WAHA_DASHBOARD_PASSWORD', 'WAHA_API_KEY', 'WAHA_WEBHOOK_SECRET')
    foreach ($key in $keys) {
        $bytes = New-Object byte[] 32
        $rng.GetBytes($bytes)
        $value = -join ($bytes | ForEach-Object { $_.ToString('x2') })
        $config = $config -replace "(?m)^$key=(?=\r?$)", "$key=$value"
    }
} finally {
    $rng.Dispose()
}
$output = [IO.File]::Open($envPath, [IO.FileMode]::CreateNew)
try {
    $bytes = [Text.Encoding]::UTF8.GetBytes($config)
    $output.Write($bytes, 0, $bytes.Length)
} finally {
    $output.Dispose()
}
Write-Host '.env dibuat dengan kata sandi dan kunci baru. Buka di editor lokal untuk mengatur peserta uji.'
