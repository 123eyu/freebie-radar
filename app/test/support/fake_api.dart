import 'dart:async';

import 'package:radar/api.dart';
import 'package:radar/feed_query.dart';
import 'package:radar/models.dart';

/// 测试用的假接口：记录调用、按需返回数据或抛错，不碰网络。
class FakeRadarApi implements RadarApi {
  FakeRadarApi({
    this.siteMode = 'selfhost',
    List<RadarItem>? items,
    Taxonomy? taxonomy,
  })  : itemList = items ?? const [],
        taxonomyData = taxonomy ?? fakeTaxonomy();

  @override
  String get baseUrl => 'http://radar.test';

  String siteMode;
  List<RadarItem> itemList;
  Taxonomy taxonomyData;
  bool loggedIn = false;
  AppUser? user;

  /// 站点配了哪些第三方登录方式（登录页据此决定显示几个入口）。
  bool oauthConfigured = false;
  bool githubConfigured = false;
  int minTrustLevel = 0;

  /// 站点开了登录墙（LOGIN_REQUIRED=1）：游客拿 bootstrap 能成，但 taxonomy 是 401。
  bool loginWall = false;
  bool loginEnabled = true;

  /// `taxonomy()` 被调了几次：用来断言「登录墙下的游客不该去拉词表」。
  int taxonomyCalls = 0;

  /// 第三方登录换会话时收到的交接码与 PKCE verifier，按顺序记录。
  final List<String> exchangedCodes = [];
  final List<String> exchangedVerifiers = [];

  /// 抛错开关：设置后对应接口直接抛 [ApiFailure]。
  String? bootstrapError;
  /// 抛非 [ApiFailure]（模拟 `_json` 直接抛 HttpException / SocketException 这类未包装异常）。
  Object? bootstrapThrow;
  String? taxonomyError;
  String? itemsError;

  /// 每个条目的详情（`item(id)` 用）；缺省时按 [itemList] 里那条返回。
  final Map<int, RadarItem> details = {};

  final List<FeedQuery> itemQueries = [];
  final List<String> loggedOutCalls = [];
  final List<({String username, String password})> loginCalls = [];
  final List<({int id, bool? starred, bool? read, bool? hidden})> patches = [];

  /// 让 `items()` 挂起，用来验证「旧响应不覆盖新结果」。
  final List<Completer<void>> itemGates = [];

  @override
  Future<SiteBootstrap> bootstrap() async {
    if (bootstrapThrow != null) throw bootstrapThrow!;
    if (bootstrapError != null) throw ApiFailure(bootstrapError!);
    return SiteBootstrap(
      siteMode: siteMode,
      loginEnabled: loginEnabled,
      // 登录墙只对「没登录的访客」生效，和真服务端一致
      loginRequired: loginWall && !loggedIn,
      isAdmin: false,
      user: loggedIn ? (user ?? const AppUser(id: 1, username: 'tester', name: '测试账号')) : null,
      guestHiddenCategories: siteMode == 'public' ? const ['pan', 'course'] : const [],
      oauthConfigured: oauthConfigured,
      githubConfigured: githubConfigured,
      minTrustLevel: minTrustLevel,
    );
  }

  @override
  Future<Taxonomy> taxonomy() async {
    taxonomyCalls += 1;
    // 登录墙生效时，真服务端对游客的 /api/taxonomy 是 401；这里照实模拟，
    // 好让「首屏顺序」这类问题在测试里就能暴露，而不是只在真机上
    if (loginWall && !loggedIn) {
      throw const ApiFailure('HTTP 401 Unauthorized\nhttp://radar.test/api/taxonomy\n\n登录后才能访问', status: 401);
    }
    if (taxonomyError != null) throw ApiFailure(taxonomyError!);
    return taxonomyData;
  }

  @override
  Future<ItemPage> items(FeedQuery query) async {
    itemQueries.add(query);
    if (itemGates.isNotEmpty) {
      await itemGates.removeAt(0).future;
    }
    if (itemsError != null) throw ApiFailure(itemsError!);
    // 和真服务端一样按 offset/limit 切片：不然分页逻辑在测试里根本没被走到。
    final start = query.offset.clamp(0, itemList.length);
    final end = (start + query.limit).clamp(start, itemList.length);
    return ItemPage(
      total: itemList.length,
      items: itemList.sublist(start, end),
      offset: query.offset,
      limit: query.limit,
    );
  }

  @override
  Future<RadarItem> item(int id) async {
    final detail = details[id];
    if (detail != null) return detail;
    for (final candidate in itemList) {
      if (candidate.id == id) return candidate;
    }
    throw ApiFailure('HTTP 404 Not Found\n/api/items/$id');
  }

  @override
  Future<List<SourceOption>> sources() async {
    return const [SourceOption(id: 'epic-free', name: 'Epic 喜加一', items: 12)];
  }

  @override
  Future<AppUser> login(String username, String password) async {
    loginCalls.add((username: username, password: password));
    if (password == 'wrong') throw const ApiFailure('HTTP 401 Unauthorized\n/api/auth/password/login\n\n用户名或密码错误');
    loggedIn = true;
    final logged = AppUser(id: 1, username: username);
    user = logged;
    return logged;
  }

  @override
  Future<AppUser> completeThirdPartyLogin(String code, String verifier) async {
    exchangedCodes.add(code);
    exchangedVerifiers.add(verifier);
    if (code == 'expired') {
      throw const ApiFailure('HTTP 401 Unauthorized\nhttp://radar.test/api/auth/app/exchange\n\n登录凭证已过期，请重新登录');
    }
    loggedIn = true;
    final logged = AppUser(id: 9, username: 'oauth-user');
    user = logged;
    return logged;
  }

  /// 模拟「登出请求网络失败」：与真实现一致，本地会话照样先清掉，再把异常抛出去。
  String? logoutError;

  @override
  Future<void> logout() async {
    loggedOutCalls.add('logout');
    loggedIn = false;
    user = null;
    if (logoutError != null) throw ApiFailure(logoutError!);
  }

  @override
  Future<ItemState> patchState(int id, {bool? starred, bool? read, bool? hidden}) async {
    patches.add((id: id, starred: starred, read: read, hidden: hidden));
    if (!loggedIn) throw const ApiFailure('需要登录', status: 401, needLogin: true);
    return ItemState(id: id, starred: starred ?? false, read: read ?? false, hidden: hidden ?? false);
  }
}

/// 与 `/api/taxonomy` 真实回包同构的最小子集。
Taxonomy fakeTaxonomy() => Taxonomy.fromJson({
      'categories': [
        {'key': 'game', 'label': '游戏'},
        {'key': 'software', 'label': '软件'},
      ],
      'kinds': [
        {'key': 'freebie', 'label': '白嫖福利'},
        {'key': 'news', 'label': '重要新闻'},
      ],
      'obtains': [
        {'key': 'free', 'label': '直接白嫖'},
      ],
      'channels': [
        {
          'key': 'verified',
          'label': '真福利',
          'categories': ['game', 'software'],
          'exclude': <String>[],
          'visible': true,
          'order': 0,
        },
        {
          'key': 'news',
          'label': '重要新闻',
          'categories': ['news'],
          'exclude': <String>[],
          'visible': true,
          'order': 1,
        },
        {
          'key': 'hidden-channel',
          'label': '隐藏频道',
          'categories': ['game'],
          'exclude': <String>[],
          'visible': false,
          'order': 2,
        },
      ],
    });

/// 一条与真实 `/api/items` 回包字段一致的条目。
RadarItem fakeItem({
  int id = 1,
  String title = 'Epic 喜加一：Alan Wake 2',
  String? category = 'game',
  String? kind = 'freebie',
  String? summary = '限时免费领取，截止到本周末。',
  String? content,
  List<String> tags = const ['epic', '限免'],
  DateTime? publishedAt,
  bool starred = false,
  bool read = false,
}) {
  return RadarItem(
    id: id,
    title: title,
    sourceId: 'epic-free',
    category: category,
    kind: kind,
    url: 'https://store.epicgames.com/p/alan-wake-2',
    summary: summary,
    content: content,
    tags: tags,
    publishedAt: publishedAt ?? DateTime(2026, 12, 10, 9, 30),
    starred: starred,
    read: read,
  );
}
