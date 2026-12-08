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

  case "$platform" in
    chrome-mv3)
      require_jq "$file" '.permissions | index("tabGroups")' 'tabGroups present'
      require_jq "$file" '.permissions | index("windows")' 'windows present'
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
