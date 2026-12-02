<#
.SYNOPSIS
    Generates a dedicated X.509 certificate (PFX) to encrypt ASP.NET Core DataProtection keys at rest
    in PostgreSQL (DATA_PROTECTION_CERT_BASE64 & DATA_PROTECTION_CERT_PASSWORD).
.EXAMPLE
    .\scripts\generate-dataprotection-cert.ps1
#>
param(
    [string]$Subject = "CN=AloBall-DataProtection-Prod",
    [int]$ValidYears = 5
)

$ErrorActionPreference = "Stop"

# Generate strong random password (32 URL-safe chars)
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$pwBytes = New-Object byte[] 24
$rng.GetBytes($pwBytes)
$password = [Convert]::ToBase64String($pwBytes).Replace('+', '-').Replace('/', '_').TrimEnd('=')

$notBefore = (Get-Date).AddMinutes(-5)
$notAfter = (Get-Date).AddYears($ValidYears)

$rsa = [System.Security.Cryptography.RSA]::Create(2048)
$req = New-Object System.Security.Cryptography.X509Certificates.CertificateRequest(
    $Subject,
    $rsa,
    [System.Security.Cryptography.HashAlgorithmName]::SHA256,
    [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)

$cert = $req.CreateSelfSigned($notBefore, $notAfter)
$pfxBytes = $cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx, $password)
$pfxBase64 = [Convert]::ToBase64String($pfxBytes)

Write-Host "`n=== ALOBALL PRODUCTION DATA PROTECTION CERT (STORE IN VERCEL / ENV SECRETS ONLY) ===" -ForegroundColor Green
Write-Host "DATA_PROTECTION_CERT_PASSWORD=$password"
Write-Host "DATA_PROTECTION_CERT_BASE64=$pfxBase64"
Write-Host "`n[!] NEVER commit these values to Git. Also purge old key-*.xml from git history if the repo was ever public:" -ForegroundColor Yellow
Write-Host "    git filter-repo --invert-paths --path-glob 'AloBall.Web/App_Data/DataProtection-Keys/*.xml'"
