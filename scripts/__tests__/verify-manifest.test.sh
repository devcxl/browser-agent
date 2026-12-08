#!/bin/bash
# `scripts/verify-manifest.sh` 的回归测试。
#
# 脚本是发布门槛的一部分：任何缺失/不符必须以非零退出，dist 下的无关目录
# 不能影响预期平台的校验结果。这里用临时目录构造 manifest 夹具，无需真实构建。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
VERIFY_SCRIPT="$REPO_ROOT/scripts/verify-manifest.sh"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

FAILURES=0

pass() {
  echo "  ✅ $1"
}

fail() {
  echo "  ❌ $1"
  FAILURES=$((FAILURES + 1))
}

write_manifest() {
  local root="$1"
  local platform="$2"
  local content="$3"
  mkdir -p "$root/$platform"
  printf '%s\n' "$content" > "$root/$platform/manifest.json"
}

write_valid_manifests() {
  local root="$1"
  write_manifest "$root" "chrome-mv3" '{
    "manifest_version": 3,
    "permissions": ["tabs", "tabGroups", "windows"],
    "side_panel": { "default_path": "sidepanel.html" },
    "host_permissions": ["<all_urls>"]
  }'
  write_manifest "$root" "firefox-mv3" '{
    "manifest_version": 3,
    "permissions": ["tabs", "tabGroups"],
    "browser_specific_settings": {
      "gecko": {
        "id": "browser-agent@devcxl.cn",
        "strict_min_version": "140.0",
        "data_collection_permissions": { "required": ["authenticationInfo", "bookmarksInfo", "browsingActivity", "personalCommunications", "websiteContent"] }
      }
    }
  }'
}

expect_pass() {
  local name="$1"
  local dir="$2"
  if output=$(bash "$VERIFY_SCRIPT" "$dir" 2>&1); then
    pass "$name"
  else
    fail "$name (expected exit 0)"
    echo "$output" | sed 's/^/      /'
  fi
}

expect_fail() {
  local name="$1"
  local dir="$2"
  local expected="$3"
  local output
  if output=$(bash "$VERIFY_SCRIPT" "$dir" 2>&1); then
    fail "$name (expected non-zero exit)"
    return
  fi
  if grep -qF "$expected" <<< "$output"; then
    pass "$name"
  else
    fail "$name (missing message: $expected)"
    echo "$output" | sed 's/^/      /'
  fi
}

echo "verify-manifest.sh tests"

# 1. 合法双平台 + 无关目录
VALID_DIR="$TMP_DIR/valid"
write_valid_manifests "$VALID_DIR"
write_manifest "$VALID_DIR" "firefox-140-test-abc" '{"manifest_version": 2}'
printf 'not a manifest\n' > "$VALID_DIR/unrelated.txt"
expect_pass "接受合法 manifest 并忽略无关目录" "$VALID_DIR"

# 2. 缺少预期平台
MISSING_DIR="$TMP_DIR/missing"
write_manifest "$MISSING_DIR" "chrome-mv3" '{
  "manifest_version": 3,
  "permissions": ["tabs", "tabGroups", "windows"],
  "side_panel": { "default_path": "sidepanel.html" },
  "host_permissions": ["<all_urls>"]
}'
expect_fail "缺少预期平台时非零退出" "$MISSING_DIR" "manifest.json missing"

# 3. Firefox 缺少 tabGroups
NO_TABGROUPS_DIR="$TMP_DIR/no-tabgroups"
write_valid_manifests "$NO_TABGROUPS_DIR"
write_manifest "$NO_TABGROUPS_DIR" "firefox-mv3" '{
  "manifest_version": 3,
  "permissions": ["tabs"],
  "browser_specific_settings": {
    "gecko": {
      "id": "browser-agent@devcxl.cn",
      "strict_min_version": "140.0",
      "data_collection_permissions": { "required": ["authenticationInfo", "bookmarksInfo", "browsingActivity", "personalCommunications", "websiteContent"] }
    }
  }
}'
expect_fail "Firefox 缺少 tabGroups 时非零退出" "$NO_TABGROUPS_DIR" "tabGroups present"

# 4. Firefox 出现 windows 权限
WINDOWS_DIR="$TMP_DIR/windows"
write_valid_manifests "$WINDOWS_DIR"
write_manifest "$WINDOWS_DIR" "firefox-mv3" '{
  "manifest_version": 3,
  "permissions": ["tabs", "tabGroups", "windows"],
  "browser_specific_settings": {
    "gecko": {
      "id": "browser-agent@devcxl.cn",
      "strict_min_version": "140.0",
      "data_collection_permissions": { "required": ["authenticationInfo", "bookmarksInfo", "browsingActivity", "personalCommunications", "websiteContent"] }
    }
  }
}'
expect_fail "Firefox 出现 windows 权限时非零退出" "$WINDOWS_DIR" "windows permission must NOT be present"

# 5. Firefox 最低版本低于 140
OLD_VERSION_DIR="$TMP_DIR/old-version"
write_valid_manifests "$OLD_VERSION_DIR"
write_manifest "$OLD_VERSION_DIR" "firefox-mv3" '{
  "manifest_version": 3,
  "permissions": ["tabs", "tabGroups"],
  "browser_specific_settings": {
    "gecko": {
      "id": "browser-agent@devcxl.cn",
      "strict_min_version": "128.0",
      "data_collection_permissions": { "required": ["authenticationInfo", "bookmarksInfo", "browsingActivity", "personalCommunications", "websiteContent"] }
    }
  }
}'
expect_fail "Firefox strict_min_version < 140 时非零退出" "$OLD_VERSION_DIR" "expected >= 140"

# 6. Chrome 不是 MV3
MV2_DIR="$TMP_DIR/mv2"
write_valid_manifests "$MV2_DIR"
write_manifest "$MV2_DIR" "chrome-mv3" '{
  "manifest_version": 2,
  "permissions": ["tabs", "tabGroups", "windows"]
}'
expect_fail "Chrome manifest_version != 3 时非零退出" "$MV2_DIR" "manifest_version is 3"

# 7. 非法 JSON
BAD_JSON_DIR="$TMP_DIR/bad-json"
write_valid_manifests "$BAD_JSON_DIR"
printf '{ invalid json\n' > "$BAD_JSON_DIR/chrome-mv3/manifest.json"
expect_fail "manifest 不是合法 JSON 时非零退出" "$BAD_JSON_DIR" "not valid JSON"

# 8. Firefox 声明收集 none，但扩展实际会向配置的 Provider 传输数据
NONE_DIR="$TMP_DIR/none"
write_valid_manifests "$NONE_DIR"
write_manifest "$NONE_DIR" "firefox-mv3" '{
  "manifest_version": 3,
  "permissions": ["tabs", "tabGroups"],
  "browser_specific_settings": {
    "gecko": {
      "id": "browser-agent@devcxl.cn",
      "strict_min_version": "140.0",
      "data_collection_permissions": { "required": ["none"] }
    }
  }
}'
expect_fail "Firefox 将 data_collection_permissions 声明为 none 时非零退出" "$NONE_DIR" "must NOT be none"

if [ "$FAILURES" -ne 0 ]; then
  echo "verify-manifest tests failed: $FAILURES"
  exit 1
fi

echo "All verify-manifest tests passed."
