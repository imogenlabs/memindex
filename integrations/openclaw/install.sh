#!/usr/bin/env bash
set -euo pipefail

readonly MIN_BUN_VERSION="1.2.0"
readonly INSTALLER_VERSION="1.0.0"

readonly MEMINDEX_RELEASE_SOURCE="https://registry.npmjs.org/memindex"
readonly MEMINDEX_WEBSITE="https://memindex.ai"
WORKER_PORT=""

NON_INTERACTIVE=""
CLI_PROVIDER=""
CLI_API_KEY=""
UPGRADE_MODE=""
CLI_VERSION=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --non-interactive)
      NON_INTERACTIVE="true"
      shift
      ;;
    --upgrade)
      UPGRADE_MODE="true"
      shift
      ;;
    --version=*)
      CLI_VERSION="${1#--version=}"
      shift
      ;;
    --version)
      CLI_VERSION="${2:-}"
      shift 2
      ;;
    --provider=*)
      CLI_PROVIDER="${1#--provider=}"
      shift
      ;;
    --provider)
      CLI_PROVIDER="${2:-}"
      shift 2
      ;;
    --api-key-file=*)
      CLI_API_KEY="$(cat -- "${1#--api-key-file=}")"
      shift
      ;;
    --api-key-file)
      CLI_API_KEY="$(cat -- "${2:?Missing API key file}")"
      shift 2
      ;;
    --api-key|--api-key=*)
      echo "Use --api-key-file or MEMINDEX_GEMINI_API_KEY / MEMINDEX_OPENROUTER_API_KEY; keys in command arguments are unsafe." >&2
      exit 2
      ;;
    *)
      shift
      ;;
  esac
done

TTY_FD=0

setup_tty() {
  if [[ -t 0 ]]; then
    TTY_FD=0
  elif [[ "$NON_INTERACTIVE" == "true" ]]; then
    TTY_FD=0
  elif [[ -r /dev/tty ]]; then
    exec 3</dev/tty
    TTY_FD=3
  else
    echo "Error: No terminal available for interactive prompts." >&2
    echo "Use --non-interactive or run directly: bash install.sh" >&2
    exit 1
  fi
}

if [[ -t 1 ]] && [[ "${TERM:-}" != "dumb" ]]; then
  readonly COLOR_RED='\033[0;31m'
  readonly COLOR_GREEN='\033[0;32m'
  readonly COLOR_YELLOW='\033[0;33m'
  readonly COLOR_BLUE='\033[0;34m'
  readonly COLOR_MAGENTA='\033[0;35m'
  readonly COLOR_CYAN='\033[0;36m'
  readonly COLOR_BOLD='\033[1m'
  readonly COLOR_RESET='\033[0m'
else
  readonly COLOR_RED=''
  readonly COLOR_GREEN=''
  readonly COLOR_YELLOW=''
  readonly COLOR_BLUE=''
  readonly COLOR_MAGENTA=''
  readonly COLOR_CYAN=''
  readonly COLOR_BOLD=''
  readonly COLOR_RESET=''
fi

info()    { echo -e "${COLOR_BLUE}ℹ${COLOR_RESET}  $*"; }
success() { echo -e "${COLOR_GREEN}✓${COLOR_RESET}  $*"; }
warn()    { echo -e "${COLOR_YELLOW}⚠${COLOR_RESET}  $*"; }
error()   { echo -e "${COLOR_RED}✗${COLOR_RESET}  $*" >&2; }

prompt_user() {
  if [[ "$NON_INTERACTIVE" == "true" ]]; then
    error "Cannot prompt in non-interactive mode: $*"
    return 1
  fi
  echo -en "${COLOR_CYAN}?${COLOR_RESET}  $* "
}

read_tty() {
  read "$@" <&"$TTY_FD"
}

CLEANUP_DIRS=()

register_cleanup_dir() {
  CLEANUP_DIRS+=("$1")
}

cleanup_on_exit() {
  local exit_code=$?
  for dir in "${CLEANUP_DIRS[@]+"${CLEANUP_DIRS[@]}"}"; do
    if [[ -d "$dir" ]]; then
      rm -rf "$dir"
    fi
  done
  if [[ $exit_code -ne 0 ]]; then
    echo "" >&2
    error "Installation failed (exit code: ${exit_code})"
    error "Any temporary files have been cleaned up."
    error "Fix the issue above and re-run the installer."
  fi
}

trap cleanup_on_exit EXIT

require_release_source() {
  if [[ -n "$MEMINDEX_RELEASE_SOURCE" ]]; then
    return 0
  fi
  echo "MemIndex is not released yet, so there is nothing to install."
  echo "Nothing on this computer was changed."
  echo "Get the release at ${MEMINDEX_WEBSITE}"
  exit 0
}

# Resolve the worker port the same way the shipped code does
# (src/shared/worker-isolation.ts + SettingsDefaultsManager.applyEnvOverrides):
#   1. An explicit MEMINDEX_WORKER_PORT env override wins over settings.
#   2. settings.json — the nested `env` block when it carries MEMINDEX_*
#      keys, the flat document otherwise (mirrors readSettings), BOM-tolerant.
#   3. Otherwise the derived install default: 38700 + (uid % 100).
resolve_worker_port() {
  local raw="${MEMINDEX_WORKER_PORT:-}"

  # 1. Explicit env override wins, matching applyEnvOverrides. An invalid
  #    value falls through to the next source instead of being used as-is.
  if [[ "$raw" =~ ^[0-9]+$ ]]; then
    if (( raw >= 1024 && raw <= 65535 )); then
      echo "$raw"
      return 0
    fi
  fi

  # 2. Persisted settings. settings.json is hand-editable, so the port can be
  #    a JSON string or number; both spellings mean the same thing.
  if command -v node &>/dev/null; then
    INSTALLER_RESOLVE_DATA_DIR="${MEMINDEX_DATA_DIR:-$HOME/.memindex}" node -e '
      const fs = require("fs");
      const path = require("path");
      const os = require("os");
      const dataDir = String(process.env.INSTALLER_RESOLVE_DATA_DIR || "").replace(/^~(?=\/|$)/, os.homedir());
      try {
        const settingsPath = path.join(dataDir, "settings.json");
        const document = JSON.parse(fs.readFileSync(settingsPath, "utf8").replace(/^\uFEFF/, ""));
        const nested = document.env;
        const source = (nested && typeof nested === "object" && !Array.isArray(nested)
          && Object.keys(nested).some((key) => key.startsWith("MEMINDEX_")))
          ? nested
          : document;
        const raw = source.MEMINDEX_WORKER_PORT;
        if (raw === undefined || raw === null) process.exit(1);
        const text = String(raw).trim();
        if (!/^\d+$/.test(text)) process.exit(1);
        const port = Number(text);
        if (!Number.isInteger(port) || port < 1024 || port > 65535) process.exit(1);
        process.stdout.write(String(port));
      } catch (e) {
        process.exit(1);
      }
    ' && return 0
  fi

  # 3. Derived install default on POSIX: 38700 + (uid % 100).
  local uid
  uid="$(id -u 2>/dev/null)" || uid=77
  echo $(( 38700 + (uid % 100 + 100) % 100 ))
}

check_worker_port() {
  local port="${1:-${WORKER_PORT:-$(resolve_worker_port)}}"
  local port_in_use=""

  if command -v lsof &>/dev/null; then
    if lsof -i ":${port}" -sTCP:LISTEN &>/dev/null; then
      port_in_use="true"
    fi
  elif command -v ss &>/dev/null; then
    if ss -tlnp 2>/dev/null | grep -q ":${port} "; then
      port_in_use="true"
    fi
  elif command -v curl &>/dev/null; then
    local response
    response="$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${port}/api/health" 2>/dev/null)" || true
    if [[ "$response" == "200" ]]; then
      port_in_use="true"
    fi
  fi

  if [[ "$port_in_use" == "true" ]]; then
    return 0
  fi
  return 1
}

is_memindex_installed() {
  if find_memindex_install_dir 2>/dev/null; then
    return 0
  fi
  return 1
}

ensure_jq_or_fallback() {
  local json_file="$1"
  shift
  local jq_filter="$1"
  shift

  if command -v jq &>/dev/null; then
    local tmp_file
    tmp_file="$(mktemp)"
    jq "$@" "$jq_filter" "$json_file" > "$tmp_file" && mv "$tmp_file" "$json_file"
    return $?
  fi

  if command -v python3 &>/dev/null; then
    :
  fi

  warn "jq not found — using node for JSON manipulation"
  return 1
}

parse_health_json() {
  local raw_json="$1"

  WORKER_VERSION=""
  WORKER_AI_PROVIDER=""
  WORKER_AI_AUTH_METHOD=""
  WORKER_INITIALIZED=""
  WORKER_REPORTED_PID=""
  WORKER_UPTIME=""

  if [[ -z "$raw_json" ]]; then
    return 0
  fi

  if command -v jq &>/dev/null; then
    WORKER_VERSION="$(echo "$raw_json" | jq -r '.version // empty' 2>/dev/null)" || true
    WORKER_AI_PROVIDER="$(echo "$raw_json" | jq -r '.ai.provider // empty' 2>/dev/null)" || true
    WORKER_AI_AUTH_METHOD="$(echo "$raw_json" | jq -r '.ai.authMethod // empty' 2>/dev/null)" || true
    WORKER_INITIALIZED="$(echo "$raw_json" | jq -r '.initialized // empty' 2>/dev/null)" || true
    WORKER_REPORTED_PID="$(echo "$raw_json" | jq -r '.pid // empty' 2>/dev/null)" || true
    WORKER_UPTIME="$(echo "$raw_json" | jq -r '.uptime // empty' 2>/dev/null)" || true
    return 0
  fi

  if command -v python3 &>/dev/null; then
    local parsed
    parsed="$(INSTALLER_HEALTH_JSON="$raw_json" python3 -c "
import json, os, sys
try:
    data = json.loads(os.environ['INSTALLER_HEALTH_JSON'])
    ai = data.get('ai') or {}
    fields = [
        str(data.get('version', '')),
        str(ai.get('provider', '')),
        str(ai.get('authMethod', '')),
        str(data.get('initialized', '')),
        str(data.get('pid', '')),
        str(data.get('uptime', '')),
    ]
    sys.stdout.write('\n'.join(fields))
except Exception:
    sys.stdout.write('\n\n\n\n\n')
" 2>/dev/null)" || true

    if [[ -n "$parsed" ]]; then
      local -a health_fields
      IFS=$'\n' read -r -d '' -a health_fields <<< "$parsed" || true
      WORKER_VERSION="${health_fields[0]:-}"
      WORKER_AI_PROVIDER="${health_fields[1]:-}"
      WORKER_AI_AUTH_METHOD="${health_fields[2]:-}"
      WORKER_INITIALIZED="${health_fields[3]:-}"
      WORKER_REPORTED_PID="${health_fields[4]:-}"
      WORKER_UPTIME="${health_fields[5]:-}"
      [[ "$WORKER_VERSION" == "None" ]] && WORKER_VERSION=""
      [[ "$WORKER_AI_PROVIDER" == "None" ]] && WORKER_AI_PROVIDER=""
      [[ "$WORKER_AI_AUTH_METHOD" == "None" ]] && WORKER_AI_AUTH_METHOD=""
      [[ "$WORKER_INITIALIZED" == "None" ]] && WORKER_INITIALIZED=""
      [[ "$WORKER_REPORTED_PID" == "None" ]] && WORKER_REPORTED_PID=""
      [[ "$WORKER_UPTIME" == "None" ]] && WORKER_UPTIME=""
    fi
    return 0
  fi

  local parsed
  parsed="$(INSTALLER_HEALTH_JSON="$raw_json" node -e "
    try {
      const data = JSON.parse(process.env.INSTALLER_HEALTH_JSON);
      const ai = data.ai || {};
      const fields = [
        data.version ?? '',
        ai.provider ?? '',
        ai.authMethod ?? '',
        data.initialized != null ? String(data.initialized) : '',
        data.pid != null ? String(data.pid) : '',
        data.uptime != null ? String(data.uptime) : '',
      ];
      process.stdout.write(fields.join('\n'));
    } catch (e) {
      process.stdout.write('\n\n\n\n\n');
    }
  " 2>/dev/null)" || true

  if [[ -n "$parsed" ]]; then
    local -a health_fields
    IFS=$'\n' read -r -d '' -a health_fields <<< "$parsed" || true
    WORKER_VERSION="${health_fields[0]:-}"
    WORKER_AI_PROVIDER="${health_fields[1]:-}"
    WORKER_AI_AUTH_METHOD="${health_fields[2]:-}"
    WORKER_INITIALIZED="${health_fields[3]:-}"
    WORKER_REPORTED_PID="${health_fields[4]:-}"
    WORKER_UPTIME="${health_fields[5]:-}"
  fi
}

format_uptime_ms() {
  local ms="$1"
  local secs=$((ms / 1000))
  if (( secs >= 3600 )); then
    echo "$((secs / 3600))h $((secs % 3600 / 60))m"
  elif (( secs >= 60 )); then
    echo "$((secs / 60))m $((secs % 60))s"
  else
    echo "${secs}s"
  fi
}

print_banner() {
  echo -e "${COLOR_MAGENTA}${COLOR_BOLD}"
  cat << 'BANNER'
   ┌─────────────────────────────────────────┐
   │    MemIndex  ×  OpenClaw                │
   │    Persistent Memory Plugin Installer   │
   └─────────────────────────────────────────┘
BANNER
  echo -e "${COLOR_RESET}"
  info "Installer v${INSTALLER_VERSION}"
  echo ""
}

PLATFORM=""
IS_WSL=""

detect_platform() {
  local uname_out
  uname_out="$(uname -s)"

  case "${uname_out}" in
    Darwin*)
      PLATFORM="macos"
      ;;
    Linux*)
      if grep -qi microsoft /proc/version 2>/dev/null; then
        PLATFORM="linux"
        IS_WSL="true"
      else
        PLATFORM="linux"
      fi
      ;;
    MINGW*|MSYS*|CYGWIN*)
      PLATFORM="windows"
      ;;
    *)
      error "Unsupported platform: ${uname_out}"
      exit 1
      ;;
  esac

  info "Detected platform: ${PLATFORM}${IS_WSL:+ (WSL)}"
}

version_gte() {
  local v1="$1" v2="$2"
  local -a parts1 parts2
  IFS='.' read -ra parts1 <<< "$v1"
  IFS='.' read -ra parts2 <<< "$v2"

  for i in 0 1 2; do
    local p1="${parts1[$i]:-0}"
    local p2="${parts2[$i]:-0}"
    if (( p1 > p2 )); then return 0; fi
    if (( p1 < p2 )); then return 1; fi
  done
  return 0
}

BUN_PATH=""

find_bun_path() {
  if command -v bun &>/dev/null; then
    BUN_PATH="$(command -v bun)"
    return 0
  fi

  local -a bun_paths=(
    "${HOME}/.bun/bin/bun"
    "/usr/local/bin/bun"
    "/opt/homebrew/bin/bun"
  )

  for candidate in "${bun_paths[@]}"; do
    if [[ -x "$candidate" ]]; then
      BUN_PATH="$candidate"
      return 0
    fi
  done

  BUN_PATH=""
  return 1
}

check_bun() {
  if ! find_bun_path; then
    return 1
  fi

  local bun_version
  bun_version="$("$BUN_PATH" --version 2>/dev/null)" || return 1

  if version_gte "$bun_version" "$MIN_BUN_VERSION"; then
    success "Bun ${bun_version} found at ${BUN_PATH}"
    return 0
  else
    warn "Bun ${bun_version} is below minimum required version ${MIN_BUN_VERSION}"
    return 1
  fi
}

install_bun() {
  info "Installing Bun runtime..."

  if ! curl -fsSL https://bun.sh/install | bash; then
    error "Failed to install Bun automatically"
    error "Please install manually:"
    error "  curl -fsSL https://bun.sh/install | bash"
    error "  Or: brew install oven-sh/bun/bun (macOS)"
    error "Then restart your terminal and re-run this installer."
    exit 1
  fi

  if ! find_bun_path; then
    error "Bun installation completed but binary not found in expected locations"
    error "Please restart your terminal and re-run this installer."
    exit 1
  fi

  local bun_version
  bun_version="$("$BUN_PATH" --version 2>/dev/null)" || true
  success "Bun ${bun_version} installed at ${BUN_PATH}"
}

UV_PATH=""

find_uv_path() {
  if command -v uv &>/dev/null; then
    UV_PATH="$(command -v uv)"
    return 0
  fi

  local -a uv_paths=(
    "${HOME}/.local/bin/uv"
    "${HOME}/.cargo/bin/uv"
    "/usr/local/bin/uv"
    "/opt/homebrew/bin/uv"
  )

  for candidate in "${uv_paths[@]}"; do
    if [[ -x "$candidate" ]]; then
      UV_PATH="$candidate"
      return 0
    fi
  done

  UV_PATH=""
  return 1
}

check_uv() {
  if ! find_uv_path; then
    return 1
  fi

  local uv_version
  uv_version="$("$UV_PATH" --version 2>/dev/null)" || return 1
  success "uv ${uv_version} found at ${UV_PATH}"
  return 0
}

install_uv() {
  info "Installing uv (Python package manager for Chroma support)..."

  if ! curl -LsSf https://astral.sh/uv/install.sh | sh; then
    error "Failed to install uv automatically"
    error "Please install manually:"
    error "  curl -LsSf https://astral.sh/uv/install.sh | sh"
    error "  Or: brew install uv (macOS)"
    error "Then restart your terminal and re-run this installer."
    exit 1
  fi

  if ! find_uv_path; then
    error "uv installation completed but binary not found in expected locations"
    error "Please restart your terminal and re-run this installer."
    exit 1
  fi

  local uv_version
  uv_version="$("$UV_PATH" --version 2>/dev/null)" || true
  success "uv ${uv_version} installed at ${UV_PATH}"
}

OPENCLAW_PATH=""

find_openclaw() {
  for bin_name in openclaw openclaw.mjs; do
    if command -v "$bin_name" &>/dev/null; then
      OPENCLAW_PATH="$(command -v "$bin_name")"
      return 0
    fi
  done

  local -a openclaw_paths=(
    "${HOME}/.openclaw/openclaw.mjs"
    "/usr/local/bin/openclaw.mjs"
    "/usr/local/bin/openclaw"
    "/usr/local/lib/node_modules/openclaw/openclaw.mjs"
    "${HOME}/.npm-global/lib/node_modules/openclaw/openclaw.mjs"
    "${HOME}/.npm-global/bin/openclaw"
  )

  if [[ -n "${NODE_PATH:-}" ]]; then
    openclaw_paths+=("${NODE_PATH}/openclaw/openclaw.mjs")
  fi

  for candidate in "${openclaw_paths[@]}"; do
    if [[ -f "$candidate" ]]; then
      OPENCLAW_PATH="$candidate"
      return 0
    fi
  done

  OPENCLAW_PATH=""
  return 1
}

check_openclaw() {
  if ! find_openclaw; then
    error "OpenClaw gateway not found"
    error ""
    error "The MemIndex plugin requires an OpenClaw gateway to be installed."
    error "Please install OpenClaw first:"
    error ""
    error "  npm install -g openclaw"
    error "  # or visit: https://openclaw.dev/docs/installation"
    error ""
    error "Then re-run this installer."
    exit 1
  fi

  success "OpenClaw gateway found at ${OPENCLAW_PATH}"
}

run_openclaw() {
  if [[ "$OPENCLAW_PATH" == *.mjs ]]; then
    node "$OPENCLAW_PATH" "$@"
  else
    "$OPENCLAW_PATH" "$@"
  fi
}

MEMINDEX_RELEASE_VERSION="${CLI_VERSION:-latest}"
PLUGIN_FRESHLY_INSTALLED=""

resolve_extension_dir() {
  local oc_config="${HOME}/.openclaw/openclaw.json"
  if [[ -f "$oc_config" ]] && command -v node &>/dev/null; then
    local existing_path
    existing_path="$(node -e "
      try {
        const c = require('$oc_config');
        const p = c?.plugins?.installs?.['memindex']?.installPath;
        if (p) console.log(p);
      } catch {}
    " 2>/dev/null)" || true
    if [[ -n "$existing_path" && "$existing_path" == */memindex ]]; then
      echo "$existing_path"
      return
    fi
    local load_path
    load_path="$(node -e "
      try {
        const c = require('$oc_config');
        const paths = c?.plugins?.load?.paths || [];
        const p = paths.find(p => p.endsWith('/memindex'));
        if (p) console.log(p);
      } catch {}
    " 2>/dev/null)" || true
    if [[ -n "$load_path" ]]; then
      echo "$load_path"
      return
    fi
  fi
  echo "${HOME}/.openclaw/extensions/memindex"
}

# A directory with the right name can still be a user's checkout. Replace
# only missing/empty directories or installs bearing our plugin manifest.
is_replaceable_memindex_plugin_dir() {
  local dir="$1"
  [[ -e "$dir" ]] || return 0
  [[ -d "$dir" ]] || return 1
  local entries
  entries="$(ls -A "$dir" 2>/dev/null)" || return 1
  [[ -z "$entries" ]] && return 0
  [[ -f "${dir}/openclaw.plugin.json" ]] || return 1
  INSTALLER_PLUGIN_MANIFEST="${dir}/openclaw.plugin.json" node -e "
    const manifest = JSON.parse(require('fs').readFileSync(process.env.INSTALLER_PLUGIN_MANIFEST, 'utf8'));
    process.exit(manifest && manifest.id === 'memindex' ? 0 : 1);
  " 2>/dev/null
}

resolve_replaceable_extension_dir() {
  local default_dir="${HOME}/.openclaw/extensions/memindex"
  local dir
  dir="$(resolve_extension_dir)"
  if ! is_replaceable_memindex_plugin_dir "$dir"; then
    warn "Leaving ${dir} untouched: it is not a MemIndex plugin install. Installing to ${default_dir} instead." >&2
    dir="$default_dir"
  fi
  if ! is_replaceable_memindex_plugin_dir "$dir"; then
    error "${dir} exists but is not a MemIndex plugin install (no openclaw.plugin.json with id \"memindex\")." >&2
    error "Move it aside and run the installer again." >&2
    return 1
  fi
  echo "$dir"
}

MEMINDEX_EXTENSION_DIR=""

RELEASE_WORK_DIR=""
RELEASE_VERSION=""
RELEASE_TARBALL=""
RELEASE_SHA512=""

resolve_release() {
  local requested="$MEMINDEX_RELEASE_VERSION"

  if [[ ! "$requested" =~ ^[A-Za-z0-9][A-Za-z0-9.+-]*$ ]]; then
    error "Not a MemIndex version: ${requested}"
    exit 1
  fi

  local tool
  for tool in curl node tar; do
    if ! command -v "$tool" &>/dev/null; then
      error "${tool} is required to install MemIndex. Install it and run this again."
      error "Nothing on this computer was changed."
      exit 1
    fi
  done

  RELEASE_WORK_DIR="$(mktemp -d)"
  register_cleanup_dir "$RELEASE_WORK_DIR"

  local status
  if ! status="$(curl -sSL -o "${RELEASE_WORK_DIR}/release.json" -w '%{http_code}' "${MEMINDEX_RELEASE_SOURCE}/${requested}")"; then
    error "Could not reach the MemIndex release source (${MEMINDEX_RELEASE_SOURCE})"
    error "Check your internet connection and try again."
    exit 1
  fi
  if [[ "$status" == "404" ]]; then
    if [[ "$requested" == "latest" ]]; then
      echo "MemIndex is not released yet, so there is nothing to install."
      echo "Nothing on this computer was changed."
      echo "Get the release at ${MEMINDEX_WEBSITE}"
      exit 0
    fi
    error "There is no MemIndex release called ${requested}. Nothing was changed."
    exit 1
  fi
  if [[ "$status" != "200" && "$status" != "000" ]]; then
    error "The MemIndex release source answered ${status}. Nothing was changed."
    exit 1
  fi

  local details
  if ! details="$(INSTALLER_RELEASE_JSON="${RELEASE_WORK_DIR}/release.json" INSTALLER_RELEASE_SOURCE="$MEMINDEX_RELEASE_SOURCE" node -e "
    const fs = require('fs');
    const doc = JSON.parse(fs.readFileSync(process.env.INSTALLER_RELEASE_JSON, 'utf8'));
    const version = String(doc.version || '');
    const tarball = String(doc.dist?.tarball || '');
    const integrity = String(doc.dist?.integrity || '');
    const prefix = process.env.INSTALLER_RELEASE_SOURCE + '/-/';
    if (doc.name !== 'memindex' || !/^[0-9A-Za-z.+-]+\$/.test(version)) throw new Error('not a MemIndex release');
    if (!tarball.startsWith(prefix) || tarball.includes('..')) throw new Error('download is not on the release source');
    const sha512 = integrity.split(/\\s+/).find((entry) => entry.startsWith('sha512-'));
    if (!sha512) throw new Error('release has no sha512 checksum');
    console.log(version);
    console.log(tarball);
    console.log(sha512.slice('sha512-'.length));
  " 2>&1)"; then
    error "The release information for MemIndex ${requested} is not usable. Nothing was changed."
    error "$details"
    exit 1
  fi

  RELEASE_VERSION="$(sed -n 1p <<< "$details")"
  RELEASE_TARBALL="$(sed -n 2p <<< "$details")"
  RELEASE_SHA512="$(sed -n 3p <<< "$details")"
  success "Found MemIndex ${RELEASE_VERSION}"
}

release_plugin_dir() {
  local package_dir="$1"
  local layout
  for layout in integrations/openclaw openclaw; do
    if [[ -f "${package_dir}/${layout}/dist/index.js" && -f "${package_dir}/${layout}/openclaw.plugin.json" ]]; then
      echo "${package_dir}/${layout}"
      return 0
    fi
  done
  return 1
}

fetch_release() {
  local work="$1"
  local version="$RELEASE_VERSION"
  local tarball="$RELEASE_TARBALL"
  local expected="$RELEASE_SHA512"

  if [[ -z "$version" || -z "$tarball" || -z "$expected" ]]; then
    error "No MemIndex release was chosen; nothing was installed."
    exit 1
  fi

  info "Downloading MemIndex ${version}..."
  if ! curl -fsSL "$tarball" -o "${work}/memindex.tgz"; then
    error "Failed to download MemIndex ${version}"
    error "Check your internet connection and try again."
    exit 1
  fi

  local actual
  actual="$(INSTALLER_TARBALL="${work}/memindex.tgz" node -e "
    const data = require('fs').readFileSync(process.env.INSTALLER_TARBALL);
    console.log(require('crypto').createHash('sha512').update(data).digest('base64'));
  ")"
  if [[ -z "$actual" || "$actual" != "$expected" ]]; then
    error "The MemIndex ${version} download does not match its published checksum."
    error "Nothing was installed. Try again; if it keeps happening, report it at ${MEMINDEX_WEBSITE}"
    exit 1
  fi
  success "Checksum verified for MemIndex ${version}"

  mkdir -p "${work}/release"
  if ! tar -xzf "${work}/memindex.tgz" -C "${work}/release"; then
    error "Could not unpack MemIndex ${version}"
    exit 1
  fi

  local required
  for required in plugin/scripts/worker-service.cjs package.json; do
    if [[ ! -f "${work}/release/package/${required}" ]]; then
      error "MemIndex ${version} is missing ${required}; nothing was installed."
      exit 1
    fi
  done
  if ! release_plugin_dir "${work}/release/package" >/dev/null; then
    error "MemIndex ${version} is missing OpenClaw plugin files in integrations/openclaw/ or openclaw/; nothing was installed."
    exit 1
  fi
}

install_plugin() {
  MEMINDEX_EXTENSION_DIR="$(resolve_extension_dir)"

  local build_dir
  build_dir="$(mktemp -d)"
  register_cleanup_dir "$build_dir"

  fetch_release "$build_dir"

  # Preserve release-verification errors before inspecting the destination.
  # Ownership still has to be proven before anything there is replaced.
  if ! MEMINDEX_EXTENSION_DIR="$(resolve_replaceable_extension_dir)"; then
    exit 1
  fi

  local bun_bin="${BUN_PATH:-bun}"
  info "Installing the worker's runtime dependencies..."
  if ! (cd "${build_dir}/release/package/plugin" && "$bun_bin" install --frozen-lockfile --ignore-scripts 2>&1); then
    error "Failed to install the MemIndex worker's dependencies; nothing was changed."
    exit 1
  fi

  local existing_plugin_dir="$MEMINDEX_EXTENSION_DIR"
  if [[ -d "$existing_plugin_dir" ]]; then
    info "Removing existing MemIndex plugin at ${existing_plugin_dir}..."
    rm -rf "$existing_plugin_dir"
  fi

  local plugin_src
  plugin_src="$(release_plugin_dir "${build_dir}/release/package")"

  local installable_dir="${build_dir}/memindex-installable"
  mkdir -p "${installable_dir}/dist"

  cp "${plugin_src}/dist/index.js" "${installable_dir}/dist/"
  cp "${plugin_src}/dist/index.d.ts" "${installable_dir}/dist/" 2>/dev/null || true
  cp "${plugin_src}/openclaw.plugin.json" "${installable_dir}/"

  INSTALLER_PACKAGE_DIR="$installable_dir" node -e "
    const pkg = {
      name: 'memindex',
      version: '1.0.0',
      type: 'module',
      main: 'dist/index.js',
      openclaw: { extensions: ['./dist/index.js'] }
    };
    require('fs').writeFileSync(process.env.INSTALLER_PACKAGE_DIR + '/package.json', JSON.stringify(pkg, null, 2));
  "

  local oc_config="${HOME}/.openclaw/openclaw.json"
  local saved_plugin_config=""
  if [[ -f "$oc_config" ]]; then
    saved_plugin_config=$(INSTALLER_CONFIG_FILE="$oc_config" node -e "
      const fs = require('fs');
      const configPath = process.env.INSTALLER_CONFIG_FILE;
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      const entry = config?.plugins?.entries?.['memindex'];
      const allowHasMemIndex = Array.isArray(config?.plugins?.allow) && config.plugins.allow.includes('memindex');
      if (entry || config?.plugins?.slots?.memory === 'memindex' || allowHasMemIndex) {
        // Save the config block so we can restore it after install
        process.stdout.write(JSON.stringify(entry?.config || {}));
        // Remove the stale entry so OpenClaw CLI can run
        if (entry) delete config.plugins.entries['memindex'];
        // Also remove stale allowlist reference — this alone can block ALL CLI commands
        if (Array.isArray(config?.plugins?.allow)) {
          config.plugins.allow = config.plugins.allow.filter((x) => x !== 'memindex');
        }
        // Also remove the slot reference — if the slot points to a plugin
        // that isn't in entries, OpenClaw's config validator rejects ALL commands
        if (config?.plugins?.slots?.memory === 'memindex') {
          delete config.plugins.slots.memory;
        }
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
      }
    " 2>/dev/null) || true
  fi

  info "Installing MemIndex plugin into OpenClaw..."
  if ! run_openclaw plugins install "$installable_dir" 2>&1; then
    error "Failed to install MemIndex plugin"
    error "Try manually: ${OPENCLAW_PATH} plugins install <path>"
    exit 1
  fi

  info "Enabling MemIndex plugin..."
  if ! run_openclaw plugins enable memindex 2>&1; then
    error "Failed to enable MemIndex plugin"
    error "Try manually: ${OPENCLAW_PATH} plugins enable memindex"
    exit 1
  fi

  if [[ -f "$oc_config" ]]; then
    if ! INSTALLER_CONFIG_FILE="$oc_config" node -e "
      const fs = require('fs');
      const configPath = process.env.INSTALLER_CONFIG_FILE;
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (!config.plugins) config.plugins = {};
      if (!Array.isArray(config.plugins.allow)) config.plugins.allow = [];
      if (!config.plugins.allow.includes('memindex')) {
        config.plugins.allow.push('memindex');
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
        console.log('Added memindex to plugins.allow');
      } else {
        console.log('memindex already in plugins.allow');
      }
    " 2>&1; then
      warn "Failed to write plugins.allow — memindex may need manual allowlisting"
    fi
  else
    info "OpenClaw config not yet materialized; will ensure allowlist in post-install"
    if run_openclaw status --json >/dev/null 2>&1 && [[ -f "$oc_config" ]]; then
      if ! INSTALLER_CONFIG_FILE="$oc_config" node -e "
        const fs = require('fs');
        const configPath = process.env.INSTALLER_CONFIG_FILE;
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        if (!config.plugins) config.plugins = {};
        if (!Array.isArray(config.plugins.allow)) config.plugins.allow = [];
        if (!config.plugins.allow.includes('memindex')) {
          config.plugins.allow.push('memindex');
          fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
          console.log('Added memindex to plugins.allow (post-materialization)');
        }
      " 2>&1; then
        warn "Failed to write plugins.allow after materialization — configure manually"
      fi
    fi
  fi

  if [[ -n "$saved_plugin_config" && "$saved_plugin_config" != "{}" ]]; then
    info "Restoring previous plugin configuration..."
    INSTALLER_CONFIG_FILE="$oc_config" INSTALLER_SAVED_CONFIG="$saved_plugin_config" node -e "
      const fs = require('fs');
      const configPath = process.env.INSTALLER_CONFIG_FILE;
      const savedConfig = JSON.parse(process.env.INSTALLER_SAVED_CONFIG);
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (config?.plugins?.entries?.['memindex']) {
        config.plugins.entries['memindex'].config = savedConfig;
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
      }
    " 2>/dev/null || warn "Could not restore previous plugin config — configure manually"
  fi

  success "MemIndex plugin installed and enabled"

  local extension_dir="$MEMINDEX_EXTENSION_DIR"
  local repo_root="${build_dir}/release/package"

  if [[ -d "$extension_dir" && -d "${repo_root}/plugin" ]]; then
    info "Copying core plugin files to ${extension_dir}..."

    cp -R "${repo_root}/plugin" "${extension_dir}/"

    local root_version
    root_version="$(node -e "console.log(require('${repo_root}/package.json').version)")"
    node -e "
      const fs = require('fs');
      const pkgPath = '${extension_dir}/package.json';
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      pkg.version = '${root_version}';
      fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
    "

    success "Core plugin files updated at ${extension_dir}"
  else
    warn "Could not copy core plugin files — worker may need manual update"
  fi

  PLUGIN_FRESHLY_INSTALLED="true"
}

PREVIOUS_MEMORY_SLOT=""

capture_previous_memory_slot() {
  local config_file="${HOME}/.openclaw/openclaw.json"
  [[ -f "$config_file" ]] || return 0
  PREVIOUS_MEMORY_SLOT="$(INSTALLER_CONFIG_FILE="$config_file" node -e "
    const fs = require('fs');
    const config = JSON.parse(fs.readFileSync(process.env.INSTALLER_CONFIG_FILE, 'utf8'));
    const slot = config?.plugins?.slots?.memory;
    if (typeof slot === 'string' && slot.length > 0 && slot !== 'memindex') {
      process.stdout.write(slot);
    }
  " 2>/dev/null)" || PREVIOUS_MEMORY_SLOT=""
}

configure_memory_slot() {
  local prior_memory_slot="${1:-${PREVIOUS_MEMORY_SLOT:-}}"
  local config_dir="${HOME}/.openclaw"
  local config_file="${config_dir}/openclaw.json"

  mkdir -p "$config_dir"

  if [[ ! -f "$config_file" ]]; then
    info "Creating OpenClaw configuration with memindex memory slot..."
    INSTALLER_CONFIG_FILE="$config_file" INSTALLER_WORKER_PORT="${WORKER_PORT:-}" node -e "
      const rawWorkerPort = process.env.INSTALLER_WORKER_PORT || '';
      if (rawWorkerPort && !/^[0-9]+$/.test(rawWorkerPort)) {
        console.error('Invalid worker port: ' + rawWorkerPort);
        process.exit(1);
      }
      const workerPort = rawWorkerPort ? Number(rawWorkerPort) : undefined;
      const config = {
        plugins: {
          slots: { memory: 'memindex' },
          entries: {
            'memindex': {
              enabled: true,
              config: {
                ...(workerPort === undefined ? {} : { workerPort }),
                syncMemoryFile: true
              }
            }
          }
        }
      };
      require('fs').writeFileSync(process.env.INSTALLER_CONFIG_FILE, JSON.stringify(config, null, 2));
    "
    success "Created ${config_file} with memory slot set to memindex"
    return 0
  fi

  info "Updating OpenClaw configuration to use memindex memory slot..."

  INSTALLER_CONFIG_FILE="$config_file" INSTALLER_PREVIOUS_MEMORY_SLOT="$prior_memory_slot" INSTALLER_WORKER_PORT="${WORKER_PORT:-}" node -e "
    const fs = require('fs');
    const configPath = process.env.INSTALLER_CONFIG_FILE;
    const rawWorkerPort = process.env.INSTALLER_WORKER_PORT || '';
    if (rawWorkerPort && !/^[0-9]+$/.test(rawWorkerPort)) {
      console.error('Invalid worker port: ' + rawWorkerPort);
      process.exit(1);
    }
    const workerPort = rawWorkerPort ? Number(rawWorkerPort) : undefined;
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

    // Ensure plugins structure exists
    if (!config.plugins) config.plugins = {};
    if (!config.plugins.slots) config.plugins.slots = {};
    if (!config.plugins.entries) config.plugins.entries = {};

    // Remember who owned the memory slot before install takes it; uninstall
    // restores it instead of leaving the slot permanently reassigned. Prefer
    // the live owner when configure_memory_slot is displacing it directly, and
    // fall back to the pre-install capture only when install_plugin already
    // claimed the slot for memindex.
    const currentMemorySlot = config.plugins.slots.memory;
    const previousMemorySlot = typeof currentMemorySlot === 'string'
      && currentMemorySlot.length > 0 && currentMemorySlot !== 'memindex'
      ? currentMemorySlot
      : (currentMemorySlot === 'memindex' ? process.env.INSTALLER_PREVIOUS_MEMORY_SLOT : currentMemorySlot);

    // Ensure memindex entry exists and is enabled
    if (!config.plugins.entries['memindex']) {
      config.plugins.entries['memindex'] = {
        enabled: true,
        config: {
          ...(workerPort === undefined ? {} : { workerPort }),
          syncMemoryFile: true
        }
      };
    } else {
      config.plugins.entries['memindex'].enabled = true;
      // Point the plugin at the resolved worker port when it names none, or
      // names the 38777 older installers wrote whatever the worker's port was.
      // Any other value is the user's deliberate choice.
      if (workerPort !== undefined) {
        const entry = config.plugins.entries['memindex'];
        const entryConfig = entry.config && typeof entry.config === 'object' ? entry.config : (entry.config = {});
        if (entryConfig.workerPort === undefined || entryConfig.workerPort === 38777) {
          entryConfig.workerPort = workerPort;
        }
      }
      // Remove unrecognized keys that cause OpenClaw config validation errors
      const allowedKeys = new Set(['enabled', 'config']);
      for (const key of Object.keys(config.plugins.entries['memindex'])) {
        if (!allowedKeys.has(key)) {
          delete config.plugins.entries['memindex'][key];
        }
      }
    }

    // Written only when another plugin really owned the slot (fresh installs
    // keep the plain config shape) and never overwritten (a reinstall cannot
    // erase the original owner). previousMemorySlot is declared in
    // openclaw.plugin.json configSchema, which rejects undeclared keys.
    const displacedAnotherOwner = typeof previousMemorySlot === 'string'
      && previousMemorySlot.length > 0 && previousMemorySlot !== 'memindex';
    if (displacedAnotherOwner) {
      const entryConfig = config.plugins.entries['memindex'].config
        || (config.plugins.entries['memindex'].config = {});
      if (entryConfig.previousMemorySlot === undefined) {
        entryConfig.previousMemorySlot = previousMemorySlot;
      }
    }
    config.plugins.slots.memory = 'memindex';

    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
  "

  success "Memory slot set to memindex in ${config_file}"
}

AI_PROVIDER=""
AI_PROVIDER_API_KEY=""

mask_api_key() {
  local key="$1"
  local len=${#key}
  if (( len <= 4 )); then
    echo "****"
  else
    local masked_len=$((len - 4))
    local mask=""
    for (( i=0; i<masked_len; i++ )); do
      mask+="*"
    done
    echo "${mask}${key: -4}"
  fi
}

setup_ai_provider() {
  echo ""
  info "AI Provider Configuration"
  echo ""

  if [[ -n "$CLI_PROVIDER" ]]; then
    case "$CLI_PROVIDER" in
      claude)
        AI_PROVIDER="claude"
        success "Selected via --provider: Claude Max Plan (CLI authentication)"
        ;;
      gemini)
        AI_PROVIDER="gemini"
        AI_PROVIDER_API_KEY="${CLI_API_KEY:-${MEMINDEX_GEMINI_API_KEY:-}}"
        if [[ -n "$AI_PROVIDER_API_KEY" ]]; then
          success "Selected via --provider: Gemini (API key configured)"
        else
          warn "Selected via --provider: Gemini (no API key — add later in ~/.memindex/settings.json)"
        fi
        ;;
      openrouter)
        AI_PROVIDER="openrouter"
        AI_PROVIDER_API_KEY="${CLI_API_KEY:-${MEMINDEX_OPENROUTER_API_KEY:-}}"
        if [[ -n "$AI_PROVIDER_API_KEY" ]]; then
          success "Selected via --provider: OpenRouter (API key configured)"
        else
          warn "Selected via --provider: OpenRouter (no API key — add later in ~/.memindex/settings.json)"
        fi
        ;;
      *)
        error "Unknown provider: ${CLI_PROVIDER}"
        error "Valid providers: claude, gemini, openrouter"
        exit 1
        ;;
    esac
    return 0
  fi

  if [[ "$NON_INTERACTIVE" == "true" ]]; then
    info "Non-interactive mode: defaulting to Claude Max Plan (no API key needed)"
    AI_PROVIDER="claude"
    return 0
  fi

  echo -e "  Choose your AI provider for MemIndex:"
  echo ""
  echo -e "  ${COLOR_BOLD}1)${COLOR_RESET} Claude Max Plan ${COLOR_GREEN}(recommended)${COLOR_RESET}"
  echo -e "     Uses your existing subscription, no API key needed"
  echo ""
  echo -e "  ${COLOR_BOLD}2)${COLOR_RESET} Gemini"
  echo -e "     Free tier available — requires API key from ai.google.dev"
  echo ""
  echo -e "  ${COLOR_BOLD}3)${COLOR_RESET} OpenRouter"
  echo -e "     Pay-per-use — requires API key from openrouter.ai"
  echo ""

  local choice
  while true; do
    prompt_user "Enter choice [1/2/3] (default: 1):"
    read_tty -r choice
    choice="${choice:-1}"

    case "$choice" in
      1)
        AI_PROVIDER="claude"
        success "Selected: Claude Max Plan (CLI authentication)"
        break
        ;;
      2)
        AI_PROVIDER="gemini"
        echo ""
        prompt_user "Enter your Gemini API key (from https://ai.google.dev):"
        read_tty -rs AI_PROVIDER_API_KEY
        echo ""
        if [[ -z "$AI_PROVIDER_API_KEY" ]]; then
          warn "No API key provided — you can add it later in ~/.memindex/settings.json"
        else
          success "Gemini API key set ($(mask_api_key "$AI_PROVIDER_API_KEY"))"
        fi
        break
        ;;
      3)
        AI_PROVIDER="openrouter"
        echo ""
        prompt_user "Enter your OpenRouter API key (from https://openrouter.ai):"
        read_tty -rs AI_PROVIDER_API_KEY
        echo ""
        if [[ -z "$AI_PROVIDER_API_KEY" ]]; then
          warn "No API key provided — you can add it later in ~/.memindex/settings.json"
        else
          success "OpenRouter API key set ($(mask_api_key "$AI_PROVIDER_API_KEY"))"
        fi
        break
        ;;
      *)
        warn "Invalid choice. Please enter 1, 2, or 3."
        ;;
    esac
  done
}

write_settings() {
  local settings_dir="${HOME}/.memindex"
  local settings_file="${settings_dir}/settings.json"

  mkdir -p -m 700 "$settings_dir"
  chmod 700 "$settings_dir"

  INSTALLER_AI_PROVIDER="$AI_PROVIDER" \
  INSTALLER_AI_API_KEY="$AI_PROVIDER_API_KEY" \
  INSTALLER_SETTINGS_FILE="$settings_file" \
  INSTALLER_WORKER_PORT="${WORKER_PORT:-}" \
  node -e "
    const fs = require('fs');
    const path = require('path');
    const homedir = require('os').homedir();
    const workerPort = process.env.INSTALLER_WORKER_PORT || '';
    if (workerPort && !/^[0-9]+$/.test(workerPort)) {
      console.error('Invalid worker port: ' + workerPort);
      process.exit(1);
    }
    const provider = process.env.INSTALLER_AI_PROVIDER;
    const apiKey = process.env.INSTALLER_AI_API_KEY || '';
    const settingsPath = process.env.INSTALLER_SETTINGS_FILE;

    // All defaults from SettingsDefaultsManager.ts
    const defaults = {
      MEMINDEX_MODEL: 'claude-haiku-4-5-20251001',
      MEMINDEX_CONTEXT_OBSERVATIONS: '50',
      ...(workerPort ? { MEMINDEX_WORKER_PORT: workerPort } : {}),
      MEMINDEX_WORKER_HOST: '127.0.0.1',
      MEMINDEX_SKIP_TOOLS: 'ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion',
      MEMINDEX_PROVIDER: 'claude',
      MEMINDEX_CLAUDE_AUTH_METHOD: 'cli',
      MEMINDEX_GEMINI_API_KEY: '',
      MEMINDEX_GEMINI_MODEL: 'gemini-flash-latest',
      MEMINDEX_GEMINI_RATE_LIMITING_ENABLED: 'true',
      MEMINDEX_OPENROUTER_API_KEY: '',
      MEMINDEX_OPENROUTER_MODEL: 'cohere/north-mini-code:free',
      MEMINDEX_OPENROUTER_SITE_URL: '',
      MEMINDEX_OPENROUTER_APP_NAME: 'memindex',
      MEMINDEX_DATA_DIR: path.join(homedir, '.memindex'),
      MEMINDEX_LOG_LEVEL: 'INFO',
      MEMINDEX_PYTHON_VERSION: '3.13',
      CLAUDE_CODE_PATH: '',
      MEMINDEX_MODE: 'code',
      MEMINDEX_CONTEXT_SHOW_READ_TOKENS: 'true',
      MEMINDEX_CONTEXT_SHOW_WORK_TOKENS: 'true',
      MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT: 'true',
      MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT: 'true',
      MEMINDEX_CONTEXT_OBSERVATION_TYPES: 'bugfix,feature,refactor,discovery,decision,change',
      MEMINDEX_CONTEXT_OBSERVATION_CONCEPTS: 'how-it-works,why-it-exists,what-changed,problem-solution,gotcha,pattern,trade-off',
      MEMINDEX_CONTEXT_FULL_COUNT: '5',
      MEMINDEX_CONTEXT_FULL_FIELD: 'narrative',
      MEMINDEX_CONTEXT_SESSION_COUNT: '10',
      MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY: 'true',
      MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE: 'false',
      MEMINDEX_FOLDER_CLAUDEMD_ENABLED: 'false',
      MEMINDEX_EXCLUDED_PROJECTS: '',
      MEMINDEX_FOLDER_MD_EXCLUDE: '[]'
    };

    // Build provider-specific overrides safely from environment variables
    const overrides = { MEMINDEX_PROVIDER: provider };
    if (provider === 'claude') {
      overrides.MEMINDEX_CLAUDE_AUTH_METHOD = 'cli';
    } else if (provider === 'gemini') {
      overrides.MEMINDEX_GEMINI_API_KEY = apiKey;
      overrides.MEMINDEX_GEMINI_MODEL = 'gemini-flash-latest';
    } else if (provider === 'openrouter') {
      overrides.MEMINDEX_OPENROUTER_API_KEY = apiKey;
      overrides.MEMINDEX_OPENROUTER_MODEL = 'cohere/north-mini-code:free';
    }

    const settings = Object.assign(defaults, overrides);

    // If settings file already exists, merge (preserve user customizations)
    if (fs.existsSync(settingsPath)) {
      try {
        let existing = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        // Handle old nested schema
        if (existing.env && typeof existing.env === 'object') {
          existing = existing.env;
        }
        // Existing settings take priority, except for provider settings we just set
        for (const key of Object.keys(existing)) {
          if (!(key in overrides) && key in defaults) {
            settings[key] = existing[key];
          }
        }
      } catch (e) {
        // Corrupted file — overwrite with fresh defaults
      }
    }

    if (fs.existsSync(settingsPath)) fs.chmodSync(settingsPath, 0o600);
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), { mode: 0o600 });
  "

  success "Settings written to ${settings_file}"
}

MEMINDEX_INSTALL_DIR=""

find_memindex_install_dir() {
  local resolved_dir
  resolved_dir="$(resolve_extension_dir)"
  local -a search_paths=(
    "$resolved_dir"
    "${HOME}/.openclaw/extensions/memindex"
    "${HOME}/.claude/plugins/marketplaces/memindex"
    "${HOME}/.openclaw/plugins/memindex"
  )

  for candidate in "${search_paths[@]}"; do
    if [[ -f "${candidate}/plugin/scripts/worker-service.cjs" ]]; then
      MEMINDEX_INSTALL_DIR="$candidate"
      return 0
    fi
  done

  local -a roots=(
    "${HOME}/.openclaw"
    "${HOME}/.claude/plugins"
  )
  for root in "${roots[@]}"; do
    if [[ -d "$root" ]]; then
      local found
      found="$(find "$root" -name "worker-service.cjs" -path "*/plugin/scripts/*" 2>/dev/null | head -n 1)" || true
      if [[ -n "$found" ]]; then
        MEMINDEX_INSTALL_DIR="${found%/plugin/scripts/worker-service.cjs}"
        return 0
      fi
    fi
  done

  MEMINDEX_INSTALL_DIR=""
  return 1
}

WORKER_PID=""
WORKER_VERSION=""
WORKER_AI_PROVIDER=""
WORKER_AI_AUTH_METHOD=""
WORKER_INITIALIZED=""
WORKER_REPORTED_PID=""
WORKER_UPTIME=""

start_worker() {
  info "Starting MemIndex worker service..."

  if ! find_memindex_install_dir; then
    error "Cannot find MemIndex plugin installation directory"
    error "Expected worker-service.cjs in one of:"
    error "  ~/.openclaw/extensions/memindex/plugin/scripts/"
    error "  ~/.claude/plugins/marketplaces/memindex/plugin/scripts/"
    error ""
    error "Try reinstalling the plugin and re-running this installer."
    return 1
  fi

  local worker_script="${MEMINDEX_INSTALL_DIR}/plugin/scripts/worker-service.cjs"
  local log_dir="${HOME}/.memindex/logs"
  local log_date
  log_date="$(date +%Y-%m-%d)"
  local log_file="${log_dir}/worker-${log_date}.log"

  mkdir -p "$log_dir"

  if [[ -z "$BUN_PATH" ]]; then
    if ! find_bun_path; then
      error "Bun not found — cannot start worker service"
      return 1
    fi
  fi

  WORKER_PORT="${WORKER_PORT:-$(resolve_worker_port)}"
  MEMINDEX_WORKER_PORT="$WORKER_PORT" nohup "$BUN_PATH" "$worker_script" \
    >> "$log_file" 2>&1 &
  WORKER_PID=$!

  local pid_file="${HOME}/.memindex/worker.pid"
  mkdir -p "${HOME}/.memindex"
  INSTALLER_PID_FILE="$pid_file" INSTALLER_WORKER_PID="$WORKER_PID" INSTALLER_WORKER_PORT="$WORKER_PORT" node -e "
    const info = {
      pid: parseInt(process.env.INSTALLER_WORKER_PID, 10),
      port: parseInt(process.env.INSTALLER_WORKER_PORT, 10),
      startedAt: new Date().toISOString(),
      version: 'installer'
    };
    require('fs').writeFileSync(process.env.INSTALLER_PID_FILE, JSON.stringify(info, null, 2));
  "

  success "Worker process started (PID: ${WORKER_PID})"
  info "Logs: ${log_file}"
}

verify_health() {
  local port="${WORKER_PORT:-$(resolve_worker_port)}"
  local max_attempts=30
  local attempt=1
  local health_url="http://127.0.0.1:${port}/api/health"
  local readiness_url="http://127.0.0.1:${port}/api/readiness"
  local health_alive=false

  info "Verifying worker health..."

  while (( attempt <= max_attempts )); do
    local http_status
    http_status="$(curl -s -o /dev/null -w "%{http_code}" "$health_url" 2>/dev/null)" || true

    if [[ "$http_status" == "200" ]]; then
      health_alive=true

      local body
      body="$(curl -s "$health_url" 2>/dev/null)" || true
      parse_health_json "$body"

      success "Worker is alive, waiting for initialization..."

      break
    fi

    info "Waiting for worker to start... (attempt ${attempt}/${max_attempts})"
    sleep 1
    attempt=$((attempt + 1))
  done

  if [[ "$health_alive" != "true" ]]; then
    warn "Worker health check timed out after ${max_attempts} attempts"
    warn "The worker may still be starting up. Check status with:"
    warn "  curl http://127.0.0.1:${WORKER_PORT}/api/health"
    warn "  Or check logs: ~/.memindex/logs/"
    return 1
  fi

  attempt=$((attempt + 1))
  while (( attempt <= max_attempts )); do
    local readiness_status
    readiness_status="$(curl -s -o /dev/null -w "%{http_code}" "$readiness_url" 2>/dev/null)" || true

    if [[ "$readiness_status" == "200" ]]; then
      success "Worker is ready!"
      return 0
    fi

    info "Waiting for worker to initialize... (attempt ${attempt}/${max_attempts})"
    sleep 1
    attempt=$((attempt + 1))
  done

  warn "Worker is running but initialization is still in progress"
  warn "This is normal on first run — the worker will finish initializing in the background."
  warn "Check readiness with: curl http://127.0.0.1:${WORKER_PORT}/api/readiness"
  return 0
}

FEED_CHANNEL=""
FEED_TARGET_ID=""
FEED_CONFIGURED=false

setup_observation_feed() {
  echo ""
  echo -e "  ${COLOR_BOLD}Real-Time Observation Feed${COLOR_RESET}"
  echo ""
  echo "  MemIndex can stream AI-compressed observations to a messaging"
  echo "  channel in real time. Every time an agent learns something,"
  echo "  you'll see it in your chat."
  echo ""

  if [[ "$NON_INTERACTIVE" == "true" ]]; then
    info "Non-interactive mode: skipping observation feed setup"
    info "Configure later in ~/.openclaw/openclaw.json under"
    info "  plugins.entries.memindex.config.observationFeed"
    return 0
  fi

  prompt_user "Would you like to set up real-time observation streaming to a messaging channel? (y/n)"
  local answer
  read_tty -r answer
  answer="${answer:-n}"

  if [[ "$answer" != [yY] && "$answer" != [yY][eE][sS] ]]; then
    echo ""
    info "Skipped observation feed setup."
    info "You can configure it later by re-running this installer or"
    info "editing ~/.openclaw/openclaw.json under"
    info "  plugins.entries.memindex.config.observationFeed"
    return 0
  fi

  echo ""
  echo -e "  ${COLOR_BOLD}Select your messaging channel:${COLOR_RESET}"
  echo ""
  echo -e "  ${COLOR_BOLD}1)${COLOR_RESET} Telegram"
  echo -e "  ${COLOR_BOLD}2)${COLOR_RESET} Discord"
  echo -e "  ${COLOR_BOLD}3)${COLOR_RESET} Slack"
  echo -e "  ${COLOR_BOLD}4)${COLOR_RESET} Signal"
  echo -e "  ${COLOR_BOLD}5)${COLOR_RESET} WhatsApp"
  echo -e "  ${COLOR_BOLD}6)${COLOR_RESET} LINE"
  echo ""

  local channel_choice
  while true; do
    prompt_user "Enter choice [1-6]:"
    read_tty -r channel_choice

    case "$channel_choice" in
      1)
        FEED_CHANNEL="telegram"
        echo ""
        echo -e "  ${COLOR_CYAN}How to find your Telegram chat ID:${COLOR_RESET}"
        echo "  Message @userinfobot on Telegram (https://t.me/userinfobot)"
        echo "  — it replies with your numeric chat ID."
        echo "  For groups, the ID is negative (e.g., -1001234567890)."
        break
        ;;
      2)
        FEED_CHANNEL="discord"
        echo ""
        echo -e "  ${COLOR_CYAN}How to find your Discord channel ID:${COLOR_RESET}"
        echo "  Enable Developer Mode (Settings → Advanced → Developer Mode),"
        echo "  right-click the target channel → Copy Channel ID"
        break
        ;;
      3)
        FEED_CHANNEL="slack"
        echo ""
        echo -e "  ${COLOR_CYAN}How to find your Slack channel ID:${COLOR_RESET}"
        echo "  Open the channel, click the channel name at top,"
        echo "  scroll to bottom — ID looks like C01ABC2DEFG"
        break
        ;;
      4)
        FEED_CHANNEL="signal"
        echo ""
        echo -e "  ${COLOR_CYAN}How to find your Signal target ID:${COLOR_RESET}"
        echo "  Use the phone number or group ID from your"
        echo "  OpenClaw Signal plugin config"
        break
        ;;
      5)
        FEED_CHANNEL="whatsapp"
        echo ""
        echo -e "  ${COLOR_CYAN}How to find your WhatsApp target ID:${COLOR_RESET}"
        echo "  Use the phone number or group JID from your"
        echo "  OpenClaw WhatsApp plugin config"
        break
        ;;
      6)
        FEED_CHANNEL="line"
        echo ""
        echo -e "  ${COLOR_CYAN}How to find your LINE target ID:${COLOR_RESET}"
        echo "  Use the user ID or group ID from the"
        echo "  LINE Developer Console"
        break
        ;;
      *)
        warn "Invalid choice. Please enter a number between 1 and 6."
        ;;
    esac
  done

  echo ""
  prompt_user "Enter your ${FEED_CHANNEL} target ID:"
  read_tty -r FEED_TARGET_ID

  if [[ -z "$FEED_TARGET_ID" ]]; then
    warn "No target ID provided — skipping observation feed setup."
    warn "You can configure it later in ~/.openclaw/openclaw.json"
    FEED_CHANNEL=""
    return 0
  fi

  success "Observation feed: ${FEED_CHANNEL} → ${FEED_TARGET_ID}"
  FEED_CONFIGURED=true
}

write_observation_feed_config() {
  if [[ "$FEED_CONFIGURED" != "true" ]]; then
    return 0
  fi

  local config_file="${HOME}/.openclaw/openclaw.json"

  if [[ ! -f "$config_file" ]]; then
    warn "OpenClaw config file not found at ${config_file}"
    warn "Cannot write observation feed config."
    return 1
  fi

  info "Writing observation feed configuration..."

  if command -v jq &>/dev/null; then
    local tmp_file
    tmp_file="$(mktemp)"
    jq --arg channel "$FEED_CHANNEL" --arg target "$FEED_TARGET_ID" '
      .plugins //= {} |
      .plugins.entries //= {} |
      .plugins.entries["memindex"] //= {"enabled": true, "config": {}} |
      .plugins.entries["memindex"].config //= {} |
      .plugins.entries["memindex"].config.observationFeed = {
        "enabled": true,
        "channel": $channel,
        "to": $target
      }
    ' "$config_file" > "$tmp_file" && mv "$tmp_file" "$config_file"
  elif command -v python3 &>/dev/null; then
    INSTALLER_FEED_CHANNEL="$FEED_CHANNEL" \
    INSTALLER_FEED_TARGET_ID="$FEED_TARGET_ID" \
    INSTALLER_CONFIG_FILE="$config_file" \
    python3 -c "
import json, os
config_path = os.environ['INSTALLER_CONFIG_FILE']
channel = os.environ['INSTALLER_FEED_CHANNEL']
target_id = os.environ['INSTALLER_FEED_TARGET_ID']

with open(config_path) as f:
    config = json.load(f)

config.setdefault('plugins', {})
config['plugins'].setdefault('entries', {})
config['plugins']['entries'].setdefault('memindex', {'enabled': True, 'config': {}})
config['plugins']['entries']['memindex'].setdefault('config', {})
config['plugins']['entries']['memindex']['config']['observationFeed'] = {
    'enabled': True,
    'channel': channel,
    'to': target_id
}

with open(config_path, 'w') as f:
    json.dump(config, f, indent=2)
"
  else
    INSTALLER_FEED_CHANNEL="$FEED_CHANNEL" \
    INSTALLER_FEED_TARGET_ID="$FEED_TARGET_ID" \
    INSTALLER_CONFIG_FILE="$config_file" \
    node -e "
      const fs = require('fs');
      const configPath = process.env.INSTALLER_CONFIG_FILE;
      const channel = process.env.INSTALLER_FEED_CHANNEL;
      const targetId = process.env.INSTALLER_FEED_TARGET_ID;

      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

      if (!config.plugins) config.plugins = {};
      if (!config.plugins.entries) config.plugins.entries = {};
      if (!config.plugins.entries['memindex']) {
        config.plugins.entries['memindex'] = { enabled: true, config: {} };
      }
      if (!config.plugins.entries['memindex'].config) {
        config.plugins.entries['memindex'].config = {};
      }

      config.plugins.entries['memindex'].config.observationFeed = {
        enabled: true,
        channel: channel,
        to: targetId
      };

      fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
    "
  fi

  success "Observation feed config written to ${config_file}"
  echo ""
  echo -e "  ${COLOR_BOLD}Observation feed summary:${COLOR_RESET}"
  echo -e "  Channel: ${COLOR_CYAN}${FEED_CHANNEL}${COLOR_RESET}"
  echo -e "  Target:  ${COLOR_CYAN}${FEED_TARGET_ID}${COLOR_RESET}"
  echo -e "  Enabled: ${COLOR_GREEN}yes${COLOR_RESET}"
  echo ""
  info "Restart your OpenClaw gateway to activate the observation feed."
  info "You should see these log lines:"
  echo "  [memindex] Observation feed starting — channel: ${FEED_CHANNEL}, target: ${FEED_TARGET_ID}"
  echo ""
  info "After restarting, run /memindex_feed in any OpenClaw chat to verify"
  info "the feed is connected."
}

print_completion_summary() {
  local provider_display=""
  case "$AI_PROVIDER" in
    claude)    provider_display="Claude Max Plan (CLI authentication)" ;;
    gemini)    provider_display="Gemini (gemini-flash-latest)" ;;
    openrouter) provider_display="OpenRouter (cohere/north-mini-code:free)" ;;
    *)         provider_display="$AI_PROVIDER" ;;
  esac

  echo ""
  echo -e "${COLOR_MAGENTA}${COLOR_BOLD}"
  echo "  ┌──────────────────────────────────────────┐"
  echo "  │       Installation Complete!              │"
  echo "  └──────────────────────────────────────────┘"
  echo -e "${COLOR_RESET}"

  echo -e "  ${COLOR_GREEN}✓${COLOR_RESET}  Dependencies installed (Bun, uv)"
  echo -e "  ${COLOR_GREEN}✓${COLOR_RESET}  OpenClaw gateway detected"

  if [[ -n "$WORKER_VERSION" ]]; then
    echo -e "  ${COLOR_GREEN}✓${COLOR_RESET}  MemIndex v${COLOR_BOLD}${WORKER_VERSION}${COLOR_RESET} installed and running"
  else
    echo -e "  ${COLOR_GREEN}✓${COLOR_RESET}  MemIndex plugin installed and enabled"
  fi

  echo -e "  ${COLOR_GREEN}✓${COLOR_RESET}  Memory slot configured"

  if [[ -n "$WORKER_AI_AUTH_METHOD" ]]; then
    echo -e "  ${COLOR_GREEN}✓${COLOR_RESET}  AI provider: ${COLOR_BOLD}${WORKER_AI_PROVIDER} (${WORKER_AI_AUTH_METHOD})${COLOR_RESET}"
  else
    echo -e "  ${COLOR_GREEN}✓${COLOR_RESET}  AI provider: ${COLOR_BOLD}${provider_display}${COLOR_RESET}"
  fi

  echo -e "  ${COLOR_GREEN}✓${COLOR_RESET}  Settings written to ~/.memindex/settings.json"

  if [[ -n "$WORKER_PID" ]] && kill -0 "$WORKER_PID" 2>/dev/null; then
    echo -e "  ${COLOR_GREEN}✓${COLOR_RESET}  Worker running on port ${COLOR_BOLD}${WORKER_PORT}${COLOR_RESET} (PID: ${WORKER_PID})"
  elif [[ -n "$WORKER_UPTIME" && "$WORKER_UPTIME" =~ ^[0-9]+$ ]] && (( WORKER_UPTIME > 0 )); then
    local uptime_formatted
    uptime_formatted="$(format_uptime_ms "$WORKER_UPTIME")"
    echo -e "  ${COLOR_GREEN}✓${COLOR_RESET}  Worker running on port ${COLOR_BOLD}${WORKER_PORT}${COLOR_RESET} (PID: ${WORKER_REPORTED_PID}, uptime: ${uptime_formatted})"
  else
    echo -e "  ${COLOR_YELLOW}⚠${COLOR_RESET}  Worker may not be running — check logs at ~/.memindex/logs/"
  fi

  if [[ "$WORKER_INITIALIZED" != "true" ]] && { [[ -n "$WORKER_REPORTED_PID" ]] || { [[ -n "$WORKER_PID" ]] && kill -0 "$WORKER_PID" 2>/dev/null; }; }; then
    echo -e "  ${COLOR_YELLOW}⚠${COLOR_RESET}  Worker is starting but still initializing (this is normal on first run)"
  fi

  if [[ "$FEED_CONFIGURED" == "true" ]]; then
    echo -e "  ${COLOR_GREEN}✓${COLOR_RESET}  Observation feed: ${COLOR_BOLD}${FEED_CHANNEL}${COLOR_RESET} → ${FEED_TARGET_ID}"
  else
    echo -e "  ${COLOR_YELLOW}─${COLOR_RESET}  Observation feed: not configured (optional)"
    echo -e "     Configure later in ~/.openclaw/openclaw.json under"
    echo -e "     plugins.entries.memindex.config.observationFeed"
  fi

  echo ""
  echo -e "  ${COLOR_BOLD}What's next?${COLOR_RESET}"
  echo ""
  echo -e "  ${COLOR_CYAN}1.${COLOR_RESET} Restart your OpenClaw gateway to load the plugin"
  echo -e "  ${COLOR_CYAN}2.${COLOR_RESET} Verify with ${COLOR_BOLD}/memindex_status${COLOR_RESET} in any OpenClaw chat"
  local viewer_url
  if viewer_url="$(node <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const home = require('node:os').homedir();
const names = ['MEMINDEX_DATA_DIR', 'AGENT_MEM_DATA_DIR'];
const firstConfigured = source => names.map(name => source?.[name]).find(value => value !== undefined);
const defaultDir = path.join(home, '.memindex');
let configured = firstConfigured(process.env);
if (!configured) {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(defaultDir, 'settings.json'), 'utf8').replace(/^\uFEFF/, ''));
    const env = doc?.env;
    const nested = env !== null && typeof env === 'object' && !Array.isArray(env)
      && Object.keys(env).some(key => /^(MEMINDEX_|AGENT_MEM_)/.test(key));
    const value = firstConfigured(nested ? env : doc);
    if (typeof value === 'string' && value) configured = value;
  } catch { /* Optional settings; use the default data folder. */ }
}
configured ||= defaultDir;
const dataDir = configured === '~' ? home
  : configured.startsWith('~/') || (process.platform === 'win32' && configured.startsWith('~\\'))
    ? path.join(home, configured.slice(2)) : configured;
let fd;
try {
  fd = fs.openSync(path.join(dataDir, 'worker-secret'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const stat = fs.fstatSync(fd);
  const secret = fs.readFileSync(fd, 'utf8');
  if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0 || !/^[a-f0-9]{64}$/.test(secret)) {
    process.exitCode = 1;
  } else {
    process.stdout.write('#worker-secret=' + secret);
  }
} catch {
  process.exitCode = 1;
} finally {
  if (fd !== undefined) fs.closeSync(fd);
}
NODE
  )"; then
    printf '  3. View memory: http://localhost:%s/%s\n' "$WORKER_PORT" "$viewer_url"
  else
    warn "Viewer link unavailable. Start the worker, then re-run this installer."
  fi
  if [[ "$FEED_CONFIGURED" == "true" ]]; then
    echo -e "  ${COLOR_CYAN}4.${COLOR_RESET} Run ${COLOR_BOLD}/memindex_feed${COLOR_RESET} to check feed status"
  fi
  echo ""
  echo -e "  ${COLOR_BOLD}To re-run this installer:${COLOR_RESET}"
  echo "  Get it again at ${MEMINDEX_WEBSITE}"
  echo ""
}

main() {
  require_release_source
  resolve_release
  setup_tty
  print_banner
  detect_platform
  WORKER_PORT="$(resolve_worker_port)"
  export WORKER_PORT

  echo ""
  info "${COLOR_BOLD}[1/8]${COLOR_RESET} Checking dependencies..."
  echo ""

  if ! check_bun; then
    install_bun
  fi

  if ! check_uv; then
    install_uv
  fi

  echo ""
  success "All dependencies satisfied"

  echo ""
  info "${COLOR_BOLD}[2/8]${COLOR_RESET} Locating OpenClaw gateway..."
  check_openclaw

  echo ""
  info "${COLOR_BOLD}[3/8]${COLOR_RESET} Installing MemIndex plugin..."

  if [[ "$UPGRADE_MODE" == "true" ]] && is_memindex_installed; then
    success "memindex already installed at ${MEMINDEX_INSTALL_DIR}"
    info "Upgrade mode: skipping download/register, updating settings only"
  else
    capture_previous_memory_slot
    install_plugin
  fi

  echo ""
  info "${COLOR_BOLD}[4/8]${COLOR_RESET} Configuring memory slot..."
  configure_memory_slot "$PREVIOUS_MEMORY_SLOT"

  echo ""
  info "${COLOR_BOLD}[5/8]${COLOR_RESET} AI provider setup..."
  setup_ai_provider

  echo ""
  info "${COLOR_BOLD}[6/8]${COLOR_RESET} Writing settings..."
  write_settings

  echo ""
  info "${COLOR_BOLD}[7/8]${COLOR_RESET} Starting worker service..."

  if check_worker_port; then
    warn "Port ${WORKER_PORT} is already in use (worker may already be running)"
    info "Checking if the existing service is healthy..."
    if verify_health; then
      local expected_version=""
      if [[ -n "$MEMINDEX_INSTALL_DIR" ]] || find_memindex_install_dir; then
        expected_version="$(INSTALLER_PKG="${MEMINDEX_INSTALL_DIR}/package.json" node -e "
          try { process.stdout.write(JSON.parse(require('fs').readFileSync(process.env.INSTALLER_PKG, 'utf8')).version || ''); }
          catch(e) {}
        " 2>/dev/null)" || true
      fi

      local needs_restart=""

      if [[ "$PLUGIN_FRESHLY_INSTALLED" == "true" ]]; then
        if [[ -n "$WORKER_VERSION" && -n "$expected_version" && "$WORKER_VERSION" != "$expected_version" ]]; then
          info "Upgrading worker from v${WORKER_VERSION} to v${expected_version}..."
        else
          info "Plugin files updated — restarting worker to load new code..."
        fi
        needs_restart="true"
      fi

      if [[ "$needs_restart" != "true" && -n "$WORKER_VERSION" && -n "$expected_version" && "$WORKER_VERSION" != "$expected_version" ]]; then
        info "Upgrading worker from v${WORKER_VERSION} to v${expected_version}..."
        needs_restart="true"
      fi

      if [[ "$needs_restart" != "true" && -n "$WORKER_AI_PROVIDER" && -n "$AI_PROVIDER" && "$WORKER_AI_PROVIDER" != "$AI_PROVIDER" ]]; then
        warn "Worker is using ${WORKER_AI_PROVIDER} but you configured ${AI_PROVIDER} — restarting to apply"
        needs_restart="true"
      fi

      if [[ "$needs_restart" == "true" ]]; then
        info "Stopping existing worker..."
        local secret_file="${HOME}/.memindex/worker-secret"
        if [[ -r "$secret_file" ]]; then
          { printf 'X-Memindex-Secret: '; cat "$secret_file"; printf '\n'; } |
            curl -s -H @- -X POST "http://127.0.0.1:${WORKER_PORT}/api/admin/shutdown" >/dev/null 2>&1 || true
        fi
        sleep 2

        if check_worker_port; then
          if [[ -n "$WORKER_REPORTED_PID" ]]; then
            kill "$WORKER_REPORTED_PID" 2>/dev/null || true
            sleep 1
          fi
          local pid_file="${HOME}/.memindex/worker.pid"
          if [[ -f "$pid_file" ]]; then
            local file_pid
            file_pid="$(INSTALLER_PID_FILE="$pid_file" node -e "
              try { process.stdout.write(String(JSON.parse(require('fs').readFileSync(process.env.INSTALLER_PID_FILE, 'utf8')).pid || '')); }
              catch(e) {}
            " 2>/dev/null)" || true
            if [[ -n "$file_pid" ]]; then
              kill "$file_pid" 2>/dev/null || true
              sleep 1
            fi
          fi
        fi

        if start_worker; then
          verify_health || true
        else
          warn "Worker restart failed — you can start it manually later"
        fi
      else
        local uptime_display=""
        if [[ -n "$WORKER_UPTIME" && "$WORKER_UPTIME" =~ ^[0-9]+$ && "$WORKER_UPTIME" != "0" ]]; then
          uptime_display="$(format_uptime_ms "$WORKER_UPTIME")"
        fi

        local status_parts=""
        if [[ -n "$WORKER_VERSION" ]]; then
          status_parts="v${WORKER_VERSION}"
        fi
        if [[ -n "$WORKER_AI_PROVIDER" ]]; then
          status_parts="${status_parts:+${status_parts}, }${WORKER_AI_PROVIDER}"
        fi
        if [[ -n "$uptime_display" ]]; then
          status_parts="${status_parts:+${status_parts}, }uptime: ${uptime_display}"
        fi

        if [[ -n "$status_parts" ]]; then
          success "Existing worker is healthy (${status_parts}) — skipping startup"
        else
          success "Existing worker is healthy — skipping startup"
        fi
      fi
    else
      warn "Port ${WORKER_PORT} is occupied but not responding to health checks"
      warn "Another process may be using this port. Stop it and re-run the installer,"
      warn "or change MEMINDEX_WORKER_PORT in ~/.memindex/settings.json"
    fi
  else
    if start_worker; then
      verify_health || true
    else
      warn "Worker startup failed — you can start it manually later"
      warn "  cd ~/.openclaw/extensions/memindex && bun plugin/scripts/worker-service.cjs"
    fi
  fi

  echo ""
  info "${COLOR_BOLD}[8/8]${COLOR_RESET} Observation feed setup..."
  setup_observation_feed
  write_observation_feed_config

  print_completion_summary
}

main "$@"
