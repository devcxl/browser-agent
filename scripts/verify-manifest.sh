#!/bin/bash
# 校验构建产物的 manifest 是否符合各平台预期。
# 任何预期平台缺失或字段不符都以非零退出；dist 下的无关目录（如临时测试产物）不参与校验。
set -euo pipefail

DIST_DIR="${1:-dist}"
FAILED=0

if ! command -v jq > /dev/null 2>&1; then
  echo "❌ jq is required to verify manifests"
  exit 1
fi

ok() {
  echo "    ✅ $1"
}

fail() {
  echo "    ❌ $1"
  FAILED=1
}

require_jq() {
  local file="$1"
  local filter="$2"
  local message="$3"
  if jq -e "$filter" "$file" > /dev/null 2>&1; then
    ok "$message"
  else
    fail "$message"
  fi
}

check_platform() {
  local platform="$1"
  local file="$DIST_DIR/$platform/manifest.json"

  echo "  Checking $platform..."
  if [ ! -f "$file" ]; then
    fail "manifest.json missing"
    return
  fi
  if ! jq -e . "$file" > /dev/null 2>&1; then
    fail "manifest.json is not valid JSON"
    return
  fi

  require_jq "$file" '.manifest_version == 3' 'manifest_version is 3'

  # 受限脚本执行（QuickJS WASM）要求 extension_pages CSP 仅新增 wasm-unsafe-eval，
  # 不得放宽为 'unsafe-eval' 或引入 sandbox 页。
  if jq -e '.content_security_policy.extension_pages | type == "string"' "$file" > /dev/null 2>&1; then
    ok 'extension_pages CSP present'
    local csp
    csp=$(jq -r '.content_security_policy.extension_pages' "$file")
    if grep -qF "script-src 'self'" <<< "$csp"; then
      ok "CSP script-src 'self'"
    else
      fail "CSP script-src 'self'"
    fi
    if grep -qF "'wasm-unsafe-eval'" <<< "$csp"; then
      ok 'CSP wasm-unsafe-eval present'
    else
      fail 'CSP wasm-unsafe-eval present'
    fi
    if grep -qF "object-src 'self'" <<< "$csp"; then
      ok "CSP object-src 'self'"
    else
      fail "CSP object-src 'self'"
    fi
    if grep -qF "'unsafe-eval'" <<< "$csp"; then
      fail "CSP must NOT allow 'unsafe-eval'"
    else
      ok "CSP 'unsafe-eval' absent"
    fi
  else
    fail 'extension_pages CSP present'
  fi
  if jq -e '.sandbox' "$file" > /dev/null 2>&1; then
    fail 'sandbox page must NOT be declared'
  else
    ok 'sandbox page absent'
  fi

  case "$platform" in
    chrome-mv3)
      require_jq "$file" '.permissions | index("tabGroups")' 'tabGroups present'
      require_jq "$file" '.permissions | index("windows")' 'windows present'
      # Chrome MV3 Service Worker 无 Worker，Code Mode 通过 offscreen document 承载 QuickJS Worker。
      require_jq "$file" '.permissions | index("offscreen")' 'offscreen permission present'
      require_jq "$file" '.side_panel.default_path == "sidepanel.html"' 'side panel entry present'
      require_jq "$file" '.host_permissions | index("<all_urls>")' 'host permission <all_urls> present'
      ;;
    firefox-mv3)
      require_jq "$file" '.browser_specific_settings.gecko.id' 'gecko.id present'
      # Firefox 140+ 有意声明 tabGroups（wxt.config.ts）；windows 不是 Firefox 的合法权限关键字。
      require_jq "$file" '.permissions | index("tabGroups")' 'tabGroups present'
      if jq -e '.permissions | index("windows")' "$file" > /dev/null 2>&1; then
        fail 'windows permission must NOT be present'
      else
        ok 'windows permission absent'
      fi
      if jq -e '.permissions | index("offscreen")' "$file" > /dev/null 2>&1; then
        fail 'offscreen permission must NOT be present'
      else
        ok 'offscreen permission absent'
      fi

      if ! jq -e '.browser_specific_settings.gecko.strict_min_version' "$file" > /dev/null 2>&1; then
        fail 'strict_min_version present'
      else
        local min_version major
        min_version=$(jq -r '.browser_specific_settings.gecko.strict_min_version' "$file")
        major=${min_version%%.*}
        if [[ "$major" =~ ^[0-9]+$ ]] && [ "$major" -ge 140 ]; then
          ok "strict_min_version $min_version (>= 140)"
        else
          fail "strict_min_version $min_version (expected >= 140)"
        fi
      fi

      require_jq "$file" '.browser_specific_settings.gecko.data_collection_permissions.required | type == "array"' 'data_collection_permissions declared'
      if jq -e '.browser_specific_settings.gecko.data_collection_permissions.required | index("none")' "$file" > /dev/null 2>&1; then
        fail 'data_collection_permissions must NOT be none (extension transmits data to configured providers)'
      else
        ok 'data_collection_permissions is not none'
      fi
      for category in authenticationInfo bookmarksInfo browsingActivity personalCommunications websiteContent; do
        require_jq "$file" ".browser_specific_settings.gecko.data_collection_permissions.required | index(\"$category\")" "data collection category $category"
      done
      ;;
    *)
      fail "unknown expected platform: $platform"
      ;;
  esac
}

echo "Verifying manifests in $DIST_DIR..."

for platform in chrome-mv3 firefox-mv3; do
  check_platform "$platform"
done

if [ "$FAILED" -ne 0 ]; then
  echo "Manifest verification failed."
  exit 1
fi

echo "All manifests verified."
