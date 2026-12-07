// A Node-API module for one small thing: a value in the login Keychain that only
// Superagent itself reads and writes without a question. Loaded into the app's
// own process (logins.ts), so the item's access list names Superagent; a shell
// command (`security …`) from an agent asking for it, or changing it, makes
// macOS ask the person. Saved logins keep their rollback counter here
// (login-vault.ts): an older copy of the vault put back on disk is refused.
//
//   get(service, account) -> string | null
//   set(service, account, value) -> boolean
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <node_api.h>

static NSString *strArg(napi_env env, napi_value v) {
  size_t len = 0;
  if (napi_get_value_string_utf8(env, v, NULL, 0, &len) != napi_ok) return nil;
  char *buf = malloc(len + 1);
  napi_get_value_string_utf8(env, v, buf, len + 1, &len);
  NSString *s = [[NSString alloc] initWithBytes:buf length:len encoding:NSUTF8StringEncoding];
  free(buf);
  return s;
}

static NSMutableDictionary *query(NSString *service, NSString *account) {
  return [@{
    (__bridge id)kSecClass : (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService : service,
    (__bridge id)kSecAttrAccount : account,
  } mutableCopy];
}

static napi_value Get(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  napi_value out;
  napi_get_null(env, &out);
  if (argc < 2) return out;
  NSString *service = strArg(env, argv[0]), *account = strArg(env, argv[1]);
  if (!service || !account) return out;
  NSMutableDictionary *q = query(service, account);
  q[(__bridge id)kSecReturnData] = @YES;
  q[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
  CFTypeRef data = NULL;
  if (SecItemCopyMatching((__bridge CFDictionaryRef)q, &data) == errSecSuccess && data) {
    NSData *d = (__bridge_transfer NSData *)data;
    napi_create_string_utf8(env, d.bytes, d.length, &out);
  }
  return out;
}

static napi_value Set(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  bool ok = false;
  if (argc >= 3) {
    NSString *service = strArg(env, argv[0]), *account = strArg(env, argv[1]), *value = strArg(env, argv[2]);
    if (service && account && value) {
      NSData *d = [value dataUsingEncoding:NSUTF8StringEncoding];
      NSMutableDictionary *q = query(service, account);
      OSStatus st = SecItemUpdate((__bridge CFDictionaryRef)q, (__bridge CFDictionaryRef) @{(__bridge id)kSecValueData : d});
      if (st == errSecItemNotFound) {
        q[(__bridge id)kSecValueData] = d;
        q[(__bridge id)kSecAttrLabel] = service;
        st = SecItemAdd((__bridge CFDictionaryRef)q, NULL);
      }
      ok = st == errSecSuccess;
    }
  }
  napi_value out;
  napi_get_boolean(env, ok, &out);
  return out;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value fn;
  napi_create_function(env, "get", NAPI_AUTO_LENGTH, Get, NULL, &fn);
  napi_set_named_property(env, exports, "get", fn);
  napi_create_function(env, "set", NAPI_AUTO_LENGTH, Set, NULL, &fn);
  napi_set_named_property(env, exports, "set", fn);
  return exports;
}

NAPI_MODULE(keychain, Init)
