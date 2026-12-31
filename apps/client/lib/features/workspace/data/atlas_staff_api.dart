import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

enum AtlasStaffOperation {
  capabilities('GET', '/atlas/capabilities'),
  branches('GET', '/atlas/branches'),
  products('GET', '/atlas/products'),
  stock('GET', '/atlas/stock'),
  sales('GET', '/atlas/sales'),
  purchaseLookup('GET', '/atlas/retail/purchase-lookup'),
  cashSessions('GET', '/atlas/cash/sessions'),
  quote('POST', '/atlas/retail/collection-quote'),
  cashSale('POST', '/atlas/sales'),
  guestNotice('POST', '/atlas/retail/guest-receipt-notice'),
  saleStatus('GET', '/atlas/retail/cash-sale-status');

  const AtlasStaffOperation(this.method, this.path);
  final String method;
  final String path;
}

class AtlasStaffFailure implements Exception {
  const AtlasStaffFailure(this.status, [this.code = 'unavailable']);
  final int status;
  final String code;
}

abstract interface class AtlasStaffOperationsProvider {
  AtlasStaffApi get staffApi;
}

class AtlasStaffApi {
  AtlasStaffApi({
    required http.Client client,
    required String apiBase,
    required Future<String?> Function() accessToken,
  }) : this._(client, Uri.parse(apiBase), accessToken);

  AtlasStaffApi._(this._client, this._base, this._accessToken) {
    if (_base.scheme != 'https' ||
        _base.host.isEmpty ||
        _base.userInfo.isNotEmpty ||
        _base.hasQuery ||
        _base.hasFragment ||
        _base.path != '/v1') {
      throw ArgumentError('An HTTPS Otya API origin is required.');
    }
  }
  final http.Client _client;
  final Uri _base;
  final Future<String?> Function() _accessToken;
  static final _id = RegExp(r'^[A-Za-z0-9._:-]{1,80}$');
  static final _key = RegExp(r'^[a-f0-9]{32}$');

  Future<Map<String, dynamic>> request(
    AtlasStaffOperation op, {
    required String companyId,
    String? branchId,
    String? search,
    String? receipt,
    String? key,
    Map<String, dynamic>? body,
  }) async {
    final scoped =
        op != AtlasStaffOperation.capabilities &&
        op != AtlasStaffOperation.branches;
    final write =
        op == AtlasStaffOperation.cashSale ||
        op == AtlasStaffOperation.quote ||
        op == AtlasStaffOperation.guestNotice;
    final keyed =
        op == AtlasStaffOperation.cashSale ||
        op == AtlasStaffOperation.saleStatus;
    if (!_id.hasMatch(companyId) ||
        (scoped && (branchId == null || !_id.hasMatch(branchId))) ||
        (!scoped && branchId != null) ||
        (keyed != (key != null)) ||
        (key != null && !_key.hasMatch(key)) ||
        (write != (body != null)) ||
        (search != null &&
            (op != AtlasStaffOperation.products ||
                search.length > 80 ||
                RegExp(r'[\x00-\x1f\x7f]').hasMatch(search))) ||
        ((op == AtlasStaffOperation.purchaseLookup) != (receipt != null)) ||
        (receipt != null && !_id.hasMatch(receipt))) {
      throw const AtlasStaffFailure(400, 'invalid_scope');
    }
    try {
      final token = await _accessToken();
      if (token == null ||
          token.isEmpty ||
          token.length > 8192 ||
          RegExp(r'\s').hasMatch(token)) {
        throw const AtlasStaffFailure(401, 'sign_in_required');
      }
      final query = <String, String>{
        if (search != null && search.isNotEmpty) 'q': search,
        if (receipt != null) 'receipt': receipt,
        if (op == AtlasStaffOperation.cashSessions) 'workArea': 'RETAIL',
      };
      final uri = _base.replace(
        path: _base.path + op.path,
        queryParameters: query.isEmpty ? null : query,
      );
      final req = http.Request(op.method, uri)
        ..followRedirects = false
        ..headers.addAll({
          'Accept': 'application/json',
          'Authorization': 'Bearer $token',
          'Cache-Control': 'no-store',
          'x-company-id': companyId,
          if (branchId != null) 'x-branch-id': branchId,
          if (key != null) 'idempotency-key': key,
          if (body != null) 'Content-Type': 'application/json',
        });
      if (body != null) req.body = jsonEncode(body);
      return await (() async {
        final response = await _client.send(req);
        if (response.statusCode >= 300 && response.statusCode < 400) {
          throw const AtlasStaffFailure(503);
        }
        final bytes = <int>[];
        await for (final chunk in response.stream) {
          if (bytes.length + chunk.length > 1024 * 1024) {
            throw const AtlasStaffFailure(503);
          }
          bytes.addAll(chunk);
        }
        final decoded = jsonDecode(utf8.decode(bytes));
        if (decoded is! Map<String, dynamic>) {
          throw const AtlasStaffFailure(503);
        }
        if (response.statusCode < 200 || response.statusCode >= 300) {
          final error = decoded['error'];
          throw AtlasStaffFailure(
            response.statusCode,
            error == 'retail_total_changed'
                ? 'retail_total_changed'
                : error == 'cash_sale_not_observed'
                ? 'cash_sale_not_observed'
                : 'unavailable',
          );
        }
        if (op == AtlasStaffOperation.cashSale && response.statusCode != 201) {
          throw const AtlasStaffFailure(503);
        }
        return decoded;
      })().timeout(const Duration(seconds: 15));
    } on AtlasStaffFailure {
      rethrow;
    } catch (_) {
      throw const AtlasStaffFailure(503);
    }
  }

  static List<Map<String, dynamic>> rows(
    Map<String, dynamic> value, {
    int max = 100,
  }) {
    final data = value['data'];
    if (data is! List ||
        data.length > max ||
        data.any((x) => x is! Map<String, dynamic>)) {
      throw const AtlasStaffFailure(503, 'invalid_response');
    }
    return data.cast<Map<String, dynamic>>();
  }

  static Map<String, dynamic> object(Map<String, dynamic> value) {
    final data = value['data'];
    if (data is! Map<String, dynamic>) {
      throw const AtlasStaffFailure(503, 'invalid_response');
    }
    return data;
  }

  static Map<String, dynamic>? receiptPreview(Map<String, dynamic> record) {
    final doc = record['customerReceipt'];
    if (doc is! Map<String, dynamic> ||
        record['saleStatus'] != 'COMPLETED' ||
        record['paymentState'] != 'CASH_RECORDED' ||
        record['receiptStatus'] != 'ISSUED' ||
        record['paymentMethod'] != 'CASH' ||
        doc['reference'] != record['receiptNumber'] ||
        !validId(doc['reference']) ||
        doc['currency'] != 'UGX' ||
        doc['paymentMethod'] != 'CASH' ||
        doc['branchName'] != record['branchName'] ||
        !_receiptText(doc['branchName'], 160) ||
        !_receiptText(doc['companyName'], 160) ||
        !_receiptText(doc['issuedAt'], 35)) {
      return null;
    }
    final issued = doc['issuedAt'] as String;
    if (!RegExp(r'^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z?$')
            .hasMatch(issued) ||
        DateTime.tryParse(issued) == null) {
      return null;
    }
    final subtotal = doc['subtotal'];
    final discount = doc['discount'];
    final tax = doc['tax'];
    final total = doc['total'];
    final raw = doc['items'];
    final transactionItems = record['items'];
    if (subtotal is! int ||
        discount is! int ||
        tax is! int ||
        total is! int ||
        ![subtotal, discount, tax, total].every(ugx) ||
        total <= 0 ||
        total != record['totalAmount'] ||
        discount > subtotal ||
        subtotal - discount + tax != total ||
        raw is! List ||
        raw.isEmpty ||
        raw.length > 200 ||
        transactionItems is! List ||
        transactionItems.length != raw.length) {
      return null;
    }
    final lines = <Map<String, dynamic>>[];
    final fingerprints = <String>[];
    final expected = <String>[];
    var grossSum = 0;
    var discountSum = 0;
    for (final row in raw) {
      if (row is! Map<String, dynamic> || !_receiptText(row['name'], 300)) {
        return null;
      }
      final qty = row['quantity'];
      final price = row['unitPrice'];
      final off = row['discount'];
      final lineTotal = row['total'];
      if (qty is! int ||
          qty < 1 ||
          qty > 10000 ||
          price is! int ||
          off is! int ||
          lineTotal is! int ||
          ![price, off, lineTotal].every(ugx)) {
        return null;
      }
      final gross = qty * price;
      if (!ugx(gross) || off > gross || gross - off != lineTotal) return null;
      grossSum += gross;
      discountSum += off;
      lines.add({
        'name': row['name'],
        'quantity': qty,
        'unitPrice': price,
        'discount': off,
        'total': lineTotal,
      });
      fingerprints.add(jsonEncode([row['name'], qty, price, lineTotal]));
    }
    for (final row in transactionItems) {
      if (row is! Map<String, dynamic>) return null;
      expected.add(
        jsonEncode([
          row['name'],
          row['quantity'],
          row['unitPrice'],
          row['total'],
        ]),
      );
    }
    fingerprints.sort();
    expected.sort();
    if (grossSum != subtotal || discountSum != discount) return null;
    for (var i = 0; i < expected.length; i++) {
      if (expected[i] != fingerprints[i]) return null;
    }
    return {
      'reference': doc['reference'],
      'companyName': doc['companyName'],
      'branchName': doc['branchName'],
      'issuedAt': issued,
      'subtotal': subtotal,
      'discount': discount,
      'tax': tax,
      'total': total,
      'items': lines,
    };
  }

  static bool _receiptText(Object? value, int max) =>
      value is String &&
      value.trim().isNotEmpty &&
      value.length <= max &&
      !RegExp(r'[\x00-\x1f\x7f]').hasMatch(value);

  static bool validId(Object? value) => value is String && _id.hasMatch(value);
  static bool ugx(Object? value) =>
      value is int && value >= 0 && value <= 1000000000000;
}
