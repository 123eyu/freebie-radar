/// `GET /api/items` 返回的单条福利。
class RadarItem {
  const RadarItem({
    required this.id,
    required this.title,
    required this.sourceId,
    this.category,
    this.url,
    this.publishedAt,
  });

  final int id;
  final String title;
  final String sourceId;
  final String? category;
  final String? url;

  /// 发布时间；源头没给发布时间时退化成首次入库时间。
  final DateTime? publishedAt;

  factory RadarItem.fromJson(Map<String, dynamic> json) {
    return RadarItem(
      id: (json['id'] as num?)?.toInt() ?? 0,
      title: (json['title'] as String?)?.trim() ?? '',
      sourceId: (json['source_id'] as String?) ?? '',
      category: json['category'] as String?,
      url: json['url'] as String?,
      publishedAt:
          _parseTime(json['published_at']) ?? _parseTime(json['first_seen_at']),
    );
  }

  /// 服务端存的是 `Date.toISOString()`，统一转成本地时区再展示。
  static DateTime? _parseTime(Object? raw) {
    if (raw is! String || raw.isEmpty) return null;
    return DateTime.tryParse(raw)?.toLocal();
  }
}
