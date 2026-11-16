import Foundation
import WebKit

@MainActor
enum T3BrowserSession {
  static func update(origin: URL, clear: Bool) async throws {
    guard origin.scheme == "https", let rawHost = origin.host else { throw URLError(.badURL) }
    let host = rawHost.lowercased()
    let store = WKWebsiteDataStore.default().httpCookieStore
    let matches: (HTTPCookie) -> Bool = { cookie in
      let domain = cookie.domain.trimmingCharacters(in: CharacterSet(charactersIn: ".")).lowercased()
      return host == domain || (cookie.domain.hasPrefix(".") && host.hasSuffix("." + domain))
    }
    let allCookies: [HTTPCookie] = await withCheckedContinuation { continuation in
      store.getAllCookies { continuation.resume(returning: $0) }
    }
    let cookies = allCookies.filter(matches)
    if clear {
      for cookie in cookies { await store.deleteCookie(cookie) }
    }
    for cookie in HTTPCookieStorage.shared.cookies ?? [] where matches(cookie) {
      HTTPCookieStorage.shared.deleteCookie(cookie)
    }
    if !clear {
      for cookie in cookies { HTTPCookieStorage.shared.setCookie(cookie) }
    }
  }

  static func installAccessCookie(origin: URL, token: String, expiresAt: Double) async throws {
    guard origin.scheme == "https", let host = origin.host,
      origin.user == nil, origin.password == nil,
      token.count <= 16_384,
      token.range(of: "^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$", options: .regularExpression) != nil,
      expiresAt.isFinite, expiresAt > Date().timeIntervalSince1970 * 1000,
      let cookie = HTTPCookie(properties: [
        .domain: host.lowercased(), .path: "/", .name: "CF_Authorization", .value: token,
        .secure: "TRUE", HTTPCookiePropertyKey("HttpOnly"): "TRUE", .expires: Date(timeIntervalSince1970: expiresAt / 1000)
      ]) else { throw URLError(.badServerResponse) }
    HTTPCookieStorage.shared.setCookie(cookie)
    await WKWebsiteDataStore.default().httpCookieStore.setCookie(cookie)
  }

  static func installSessionCookie(origin: URL, name: String, token: String) async throws {
    guard origin.scheme == "https", let host = origin.host,
      origin.user == nil, origin.password == nil,
      name.range(of: "^t3_session(?:_[A-Za-z0-9_]+)?$", options: .regularExpression) != nil,
      !token.isEmpty, token.count <= 16_384,
      token.rangeOfCharacter(from: CharacterSet(charactersIn: ";,\r\n")) == nil,
      let cookie = HTTPCookie(properties: [
        .domain: host.lowercased(), .path: "/", .name: name, .value: token, .secure: "TRUE", HTTPCookiePropertyKey("HttpOnly"): "TRUE"
      ]) else { throw URLError(.badServerResponse) }
    HTTPCookieStorage.shared.setCookie(cookie)
    await WKWebsiteDataStore.default().httpCookieStore.setCookie(cookie)
  }

}
