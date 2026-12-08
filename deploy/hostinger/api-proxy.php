<?php
/**
 * api-proxy.php — Hostinger CloudLinux LiteSpeed streaming reverse proxy for NexaSpeech Control API.
 *
 * Connects to `../run/api.sock` (`LISTEN_SOCKET`) because Hostinger CloudLinux refuses loopback TCP
 * between processes of the same account, and streams requests & SSE responses (`X-Accel-Buffering: no`)
 * chunk-by-chunk with zero output buffering.
 */
declare(strict_types=1);

const UPSTREAM_ORIGIN   = 'http://127.0.0.1:3001';
const UPSTREAM_SOCKET   = __DIR__ . '/../run/api.sock';
const CONNECT_TIMEOUT_S = 5;
const CURL_BUFFER_BYTES = 65536;

error_reporting(E_ALL);
@ini_set('display_errors', '0');
@ini_set('log_errors', '1');
@ini_set('zlib.output_compression', '0');
@set_time_limit(0);
ignore_user_abort(false);
while (ob_get_level() > 0) { @ob_end_clean(); }
header_remove('X-Powered-By');
if (function_exists('apache_setenv')) { @apache_setenv('no-gzip', '1'); }

function clean(string $v): string {
    return str_replace(["\r", "\n", "\0"], '', $v);
}

$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
$uri    = $_SERVER['REQUEST_URI'] ?? '/api/health';

$ch = curl_init(UPSTREAM_ORIGIN . $uri);
if (file_exists(UPSTREAM_SOCKET)) {
    curl_setopt($ch, CURLOPT_UNIX_SOCKET_PATH, UPSTREAM_SOCKET);
}
curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, CONNECT_TIMEOUT_S);
curl_setopt($ch, CURLOPT_BUFFERSIZE, CURL_BUFFER_BYTES);
curl_setopt($ch, CURLOPT_RETURNTRANSFER, false);
curl_setopt($ch, CURLOPT_HEADER, false);

$forwardHeaders = [];
$incoming = function_exists('getallheaders') ? (getallheaders() ?: []) : [];
foreach ($incoming as $k => $v) {
    $lk = strtolower((string)$k);
    if (in_array($lk, ['connection', 'keep-alive', 'transfer-encoding', 'x-real-ip', 'x-forwarded-proto', 'forwarded'], true)) {
        continue;
    }
    $forwardHeaders[] = clean((string)$k) . ': ' . clean((string)$v);
}
$remoteAddr = $_SERVER['REMOTE_ADDR'] ?? '127.0.0.1';
$xff = isset($incoming['X-Forwarded-For']) ? ($incoming['X-Forwarded-For'] . ', ' . $remoteAddr) : $remoteAddr;
$forwardHeaders[] = 'X-Forwarded-For: ' . clean($xff);
$forwardHeaders[] = 'X-Real-IP: ' . clean($remoteAddr);
$forwardHeaders[] = 'X-Forwarded-Proto: ' . ((!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'https' : 'http');

if (!isset($incoming['Authorization']) && !empty($_SERVER['REDIRECT_HTTP_AUTHORIZATION'])) {
    $forwardHeaders[] = 'Authorization: ' . clean((string)$_SERVER['REDIRECT_HTTP_AUTHORIZATION']);
}

curl_setopt($ch, CURLOPT_HTTPHEADER, $forwardHeaders);

if (!in_array($method, ['GET', 'HEAD'], true)) {
    $in = fopen('php://input', 'rb');
    curl_setopt($ch, CURLOPT_UPLOAD, true);
    curl_setopt($ch, CURLOPT_READFUNCTION, static function ($ch, $fd, int $len) use ($in): string {
        $data = fread($in, $len);
        return $data === false ? '' : $data;
    });
}

curl_setopt($ch, CURLOPT_HEADERFUNCTION, static function ($ch, string $line): int {
    $trimmed = trim($line);
    if ($trimmed === '') return strlen($line);
    if (stripos($trimmed, 'HTTP/') === 0) {
        $parts = explode(' ', $trimmed, 3);
        if (isset($parts[1])) http_response_code((int)$parts[1]);
        return strlen($line);
    }
    $colon = strpos($trimmed, ':');
    if ($colon !== false) {
        $name = strtolower(trim(substr($trimmed, 0, $colon)));
        if (!in_array($name, ['transfer-encoding', 'connection', 'keep-alive'], true)) {
            header($trimmed, $name !== 'set-cookie');
        }
    }
    return strlen($line);
});

curl_setopt($ch, CURLOPT_WRITEFUNCTION, static function ($ch, string $chunk): int {
    echo $chunk;
    flush();
    return strlen($chunk);
});

$ok = curl_exec($ch);
if ($ok === false && !headers_sent()) {
    http_response_code(502);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['ok' => false, 'error' => ['code' => 'UPSTREAM_DOWN', 'message' => 'NexaSpeech Control API is unreachable']]);
}
curl_close($ch);
