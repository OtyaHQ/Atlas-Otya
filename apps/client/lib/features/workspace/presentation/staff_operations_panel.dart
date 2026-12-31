import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../data/atlas_staff_api.dart';
import '../data/receipt_printing.dart';
import 'guest_receipt_notice_form.dart';

class StaffOperationsPanel extends StatefulWidget {
  const StaffOperationsPanel({
    super.key,
    required this.api,
    required this.companyId,
    required this.identitySubject,
    required this.role,
    required this.retail,
  });
  final AtlasStaffApi api;
  final String companyId, identitySubject, role;
  final bool retail;
  @override
  State<StaffOperationsPanel> createState() => _StaffOperationsPanelState();
}

class _StaffOperationsPanelState extends State<StaffOperationsPanel> {
  static const store = FlutterSecureStorage(
    aOptions: AndroidOptions(encryptedSharedPreferences: true),
  );
  final search = TextEditingController(),
      phone = TextEditingController(),
      quantity = TextEditingController(text: '1');
  String? branch, drawer, product;
  bool busy = false,
      ready = false,
      checkout = false,
      linkAvailable = false,
      link = false,
      received = false;
  bool history = false;
  bool historyLoaded = false;
  String message = '';
  List<Map<String, dynamic>> branches = [],
      products = [],
      drawers = [],
      records = [];
  final cart = <String, int>{};
  final transactionDetailsKey = GlobalKey();
  Map<String, dynamic>? quote, pending, attempt, receipt;
  String get storageKey => 'atlas_pending_cash_v1_${widget.companyId}';
  bool get privileged => ['OWNER', 'ADMIN'].contains(widget.role);
  bool get canSell =>
      ['OWNER', 'ADMIN', 'MANAGER', 'CASHIER'].contains(widget.role) &&
      widget.identitySubject.isNotEmpty;
  String amount(Object? v) =>
      AtlasStaffApi.ugx(v) ? 'UGX $v' : 'Amount unavailable';
  String str(Object? v) => v is String ? v : '';
  Future<Map<String, dynamic>> call(
    AtlasStaffOperation op, {
    String? branchId,
    String? q,
    String? ref,
    String? key,
    Map<String, dynamic>? body,
  }) => widget.api.request(
    op,
    companyId: widget.companyId,
    branchId: branchId,
    search: q,
    receipt: ref,
    key: key,
    body: body,
  );

  @override
  void initState() {
    super.initState();
    _initialize();
  }

  @override
  void dispose() {
    search.dispose();
    phone.dispose();
    quantity.dispose();
    super.dispose();
  }

  Future<void> run(Future<void> Function() work) async {
    if (busy) return;
    setState(() {
      busy = true;
      message = '';
    });
    try {
      await work();
    } on AtlasStaffFailure catch (e) {
      if (mounted) {
        message = e.status == 401
            ? 'Sign in again to renew access. No unconfirmed sale is retried automatically.'
            : e.status == 403
            ? 'Your branch or duty does not permit this operation.'
            : 'Atlas could not confirm this request. Check the existing record before retrying.';
      }
    } catch (_) {
      if (mounted) message = 'Could not confirm the result. Check your connection and any pending checkout.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  void invalidate() {
    quote = null;
    received = false;
    receipt = null;
  }

  Future<void> _initialize() => run(() async {
    if (widget.retail) {
      final raw = await store.read(key: storageKey);
      if (!mounted) return;
      if (raw != null) {
        final value = jsonDecode(raw);
        if (value is! Map<String, dynamic> ||
            !AtlasStaffApi.validId(value['branch']) ||
            value['key'] is! String ||
            !RegExp(r'^[a-f0-9]{32}$').hasMatch(value['key'] as String)) {
          throw const AtlasStaffFailure(503);
        }
        pending = value;
      }
      ready = true;
    }
    final result = AtlasStaffApi.rows(await call(AtlasStaffOperation.branches));
    if (!mounted) return;
    branches = result
        .where((r) => AtlasStaffApi.validId(r['id']) && r['name'] is String)
        .map((r) => {'id': r['id'], 'name': r['name']})
        .toList();
    branch = branches.length == 1 ? branches.first['id'] as String : null;
    if (branch != null && pending == null) await load();
  });
  Future<void> load() async {
    final scope = branch;
    if (scope == null) return;
    invalidate();
    products = [];
    drawers = [];
    records = [];
    historyLoaded = false;
    checkout = false;
    linkAvailable = false;
    link = false;
    phone.clear();
    drawer = null;
    if (!widget.retail) {
      final rows = AtlasStaffApi.rows(
        await call(AtlasStaffOperation.stock, branchId: scope),
        max: 500,
      );
      if (!mounted || scope != branch) return;
      records = rows
          .map(
            (r) => {
              'name': r['name'],
              'sku': r['sku'],
              'quantity': r['quantity_on_hand'],
              'location': r['location_name'],
            },
          )
          .toList();
      return;
    }
    if (history) {
      await loadTransactions();
      return;
    }
    final catalog = AtlasStaffApi.rows(
      await call(
        AtlasStaffOperation.products,
        branchId: scope,
        q: search.text.trim(),
      ),
    );
    if (!mounted || scope != branch) return;
    products = catalog
        .where(
          (r) =>
              AtlasStaffApi.validId(r['id']) &&
              r['name'] is String &&
              r['status'] == 'ACTIVE' &&
              r['currency'] == 'UGX' &&
              AtlasStaffApi.ugx(r['selling_amount']),
        )
        .map(
          (r) => {
            'id': r['id'],
            'name': r['name'],
            'sku': r['sku'],
            'amount': r['selling_amount'],
          },
        )
        .toList();
    if (!canSell) return;
    final caps = await call(AtlasStaffOperation.capabilities);
    if (!mounted || scope != branch) return;
    if (caps['reviewedCashCheckout'] != true) return;
    checkout = true;
    linkAvailable = caps['automaticCustomerReceipts'] == true;
    final sessions = AtlasStaffApi.rows(
      await call(AtlasStaffOperation.cashSessions, branchId: scope),
    );
    if (!mounted || scope != branch) return;
    drawers = sessions
        .where(
          (r) =>
              r['branch_id'] == scope &&
              r['status'] == 'OPEN' &&
              r['work_area'] == 'RETAIL' &&
              (privileged || r['opened_by'] == widget.identitySubject) &&
              AtlasStaffApi.validId(r['id']),
        )
        .map((r) => {'id': r['id'], 'name': r['cash_account_name']})
        .toList();
    if (drawers.length == 1) drawer = drawers.first['id'] as String;
  }

  Future<void> loadTransactions() async {
    final scope = branch;
    if (scope == null) return;
    receipt = null;
    records = [];
    historyLoaded = false;
    final recent = AtlasStaffApi.rows(
      await call(AtlasStaffOperation.sales, branchId: scope),
    );
    if (!mounted || scope != branch || !history) return;
    records = recent
        .where(
          (r) =>
              AtlasStaffApi.validId(r['receipt_number']) &&
              AtlasStaffApi.ugx(r['total_amount']),
        )
        .map(
          (r) => {
            'ref': r['receipt_number'],
            'amount': r['total_amount'],
            'status': r['status'],
          },
        )
        .toList();
    historyLoaded = true;
  }

  Future<void> switchHistory(bool value) async {
    if (history == value || pending != null) return;
    history = value;
    receipt = null;
    if (value) {
      await loadTransactions();
    } else {
      await load();
    }
  }

  List<Map<String, dynamic>> lines() => cart.entries
      .map((e) => {'productId': e.key, 'quantity': e.value})
      .toList();
  Future<void> review() async {
    if (branch == null || drawer == null || cart.isEmpty || !checkout) return;
    invalidate();
    final data = AtlasStaffApi.object(
      await call(
        AtlasStaffOperation.quote,
        branchId: branch,
        body: {'items': lines()},
      ),
    );
    if (!mounted) return;
    final total = data['totalAmount'], raw = data['lines'];
    if (data['currency'] != 'UGX' ||
        data['status'] != 'QUOTE_ONLY' ||
        data['paymentInitiated'] != false ||
        data['stockReserved'] != false ||
        !AtlasStaffApi.ugx(total) ||
        total == 0 ||
        raw is! List ||
        raw.length != cart.length) {
      throw const AtlasStaffFailure(503);
    }
    final remaining = Map<String, int>.from(cart);
    var sum = 0;
    for (final row in raw) {
      if (row is! Map<String, dynamic> ||
          row['name'] is! String ||
          remaining.remove(row['productId']) != row['quantity'] ||
          !AtlasStaffApi.ugx(row['unitPriceAmount']) ||
          !AtlasStaffApi.ugx(row['lineTotalAmount']) ||
          row['quantity'] is! int ||
          (row['quantity'] as int) * (row['unitPriceAmount'] as int) !=
              row['lineTotalAmount']) {
        throw const AtlasStaffFailure(503);
      }
      sum += row['lineTotalAmount'] as int;
    }
    if (remaining.isNotEmpty || sum != total) {
      throw const AtlasStaffFailure(503);
    }
    quote = {
      'total': sum,
      'lines': raw
          .cast<Map<String, dynamic>>()
          .map(
            (r) => {
              'name': r['name'],
              'quantity': r['quantity'],
              'amount': r['lineTotalAmount'],
            },
          )
          .toList(),
    };
  }

  Future<void> settle({required bool recover, bool retry = false}) async {
    if (!ready || !canSell) return;
    final isNew = !recover && !retry;
    if (isNew) {
      if (!received ||
          quote == null ||
          branch == null ||
          drawer == null ||
          cart.isEmpty ||
          !checkout ||
          pending != null) {
        return;
      }
      if (link &&
          (!linkAvailable ||
              !RegExp(r'^\+256[0-9]{9}$').hasMatch(phone.text.trim()))) {
        return;
      }
      final saved = await store.read(key: storageKey);
      if (!mounted) return;
      if (saved != null) {
        message = 'An unresolved checkout already exists. Reopen this screen and recover it first.';
        ready = false;
        return;
      }
      final random = Random.secure();
      final key = List.generate(
        16,
        (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
      ).join();
      final marker = {'key': key, 'branch': branch!};
      // Persist only recovery reference + branch before the write; never persist customer phone, cart, or tender.
      await store.write(key: storageKey, value: jsonEncode(marker));
      if (!mounted) return;
      pending = marker;
      attempt = {
        'paymentMethod': 'CASH',
        'cashSessionId': drawer,
        'items': lines(),
        'expectedTotalAmount': quote!['total'],
        if (link) 'customerPhone': phone.text.trim(),
        if (link) 'customerReceiptRequested': true,
      };
    }
    final marker = pending;
    if (marker == null || (!recover && attempt == null)) return;
    try {
      final caps = await call(AtlasStaffOperation.capabilities);
      if (!mounted) return;
      if (caps['reviewedCashCheckout'] != true) {
        throw const AtlasStaffFailure(503);
      }
      if (!recover &&
          attempt!.containsKey('customerPhone') &&
          caps['automaticCustomerReceipts'] != true) {
        throw const AtlasStaffFailure(503);
      }
      final data = AtlasStaffApi.object(
        await call(
          recover
              ? AtlasStaffOperation.saleStatus
              : AtlasStaffOperation.cashSale,
          branchId: marker['branch'] as String,
          key: marker['key'] as String,
          body: recover ? null : attempt,
        ),
      );
      if (!mounted) return;
      if (!AtlasStaffApi.validId(data['receiptNumber']) ||
          data['currency'] != 'UGX' ||
          !AtlasStaffApi.ugx(data['totalAmount']) ||
          data['status'] is! String ||
          (!recover &&
              (data['status'] != 'COMPLETED' ||
                  data['totalAmount'] != attempt!['expectedTotalAmount'] ||
                  data['cashSessionId'] != attempt!['cashSessionId'] ||
                  !AtlasStaffApi.validId(data['issuedReceiptId'])))) {
        throw const AtlasStaffFailure(503);
      }
      await store.delete(key: storageKey);
      if (!mounted) return;
      pending = null;
      attempt = null;
      cart.clear();
      phone.clear();
      link = false;
      invalidate();
      receipt = {
        'ref': data['receiptNumber'],
        'amount': data['totalAmount'],
        'status': data['status'],
        'branch': marker['branch'],
      };
      // The confirmed outcome is independent of the follow-up receipt lookup.
      // If read-back fails, keep the original result and never retry the sale.
      final reference = str(receipt!['ref']);
      final scope = str(receipt!['branch']);
      try {
        await lookup(reference, receiptBranch: scope);
        if (!mounted) return;
        message = 'Recorded transaction loaded. Review its current details.';
      } catch (_) {
        if (!mounted) return;
        message =
            'Sale recorded. Verify its current details before releasing goods.';
        revealTransactionDetails();
      }
    } on AtlasStaffFailure catch (e) {
      if (!mounted) return;
      if (isNew && e.code == 'retail_total_changed' && e.status == 409) {
        await store.delete(key: storageKey);
        if (!mounted) return;
        pending = null;
        attempt = null;
        invalidate();
        message = 'Price changed before posting. Review a new quote.';
        return;
      }
      message = recover && e.status == 404
          ? 'No sale observed yet. Do not record it again. Retry the original request or ask a manager to reconcile.'
          : 'Sale not confirmed. Do not record another sale. Check this reference or retry the exact request.';
    }
  }

  void revealTransactionDetails() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final detailContext = transactionDetailsKey.currentContext;
      if (mounted && detailContext != null) {
        unawaited(
          Scrollable.ensureVisible(
            detailContext,
            duration: const Duration(milliseconds: 180),
          ),
        );
      }
    });
  }

  Future<void> lookup(String reference, {String? receiptBranch}) async {
    final scope = receiptBranch ?? branch;
    if (receipt?['ref'] != reference || receipt?['branch'] != scope) {
      receipt = null;
    }
    final data = AtlasStaffApi.object(
      await call(
        AtlasStaffOperation.purchaseLookup,
        branchId: scope,
        ref: reference,
      ),
    );
    if (!mounted) return;
    if (data['receiptNumber'] != reference ||
        data['currency'] != 'UGX' ||
        !AtlasStaffApi.ugx(data['totalAmount']) ||
        data['saleStatus'] is! String ||
        !const [
          'CASH_RECORDED',
          'ELECTRONIC_REVIEW',
          'REVERSAL_REVIEW',
          'RECORD_REVIEW',
          'NOT_CONFIRMED',
        ].contains(data['paymentState'])) {
      throw const AtlasStaffFailure(503);
    }
    receipt = {
      'ref': reference,
      'amount': data['totalAmount'],
      'status': data['saleStatus'],
      'payment': data['paymentState'],
      'branch': scope,
      'document': AtlasStaffApi.receiptPreview(data),
      'guestNoticeAvailable': data['guestNoticeAvailable'] == true,
      if (const [
        'RESERVED',
        'ACCEPTED',
        'DELIVERY_UNKNOWN',
      ].contains(data['guestNoticeStatus']))
        'guestNoticeStatus': data['guestNoticeStatus'],
    };
    revealTransactionDetails();
  }

  Future<void> sendGuestNotice(String phone) async {
    final reference = str(receipt?['ref']);
    final scope = str(receipt?['branch']);
    if (receipt?['document'] == null ||
        receipt?['guestNoticeAvailable'] != true ||
        !AtlasStaffApi.validId(reference) ||
        !AtlasStaffApi.validId(scope)) {
      return;
    }
    // A transport failure must not cause a repeated paid request.
    receipt?['guestNoticeAvailable'] = false;
    try {
      final result = AtlasStaffApi.object(
        await call(
          AtlasStaffOperation.guestNotice,
          branchId: scope,
          body: {
            'channel': 'PRINT_SMS',
            'receiptReference': reference,
            'phone': phone,
            'customerConfirmed': true,
            'phoneConfirmed': true,
          },
        ),
      );
      if (!mounted) return;
      message = result['status'] == 'ACCEPTED'
          ? 'SMS accepted by provider. Delivery is not confirmed.'
          : 'Message unconfirmed or already requested. Keep the paper receipt.';
    } catch (_) {
      if (mounted) {
        message = 'Message outcome unconfirmed. Keep the printed receipt.';
      }
    }
  }

  Future<void> printReceipt() async {
    final reference = str(receipt?['ref']);
    final scope = str(receipt?['branch']);
    if (!AtlasStaffApi.validId(reference) || !AtlasStaffApi.validId(scope)) {
      return;
    }
    // Remove the previously printable projection before fetching current status.
    // A failed/voided/refunded lookup must never print a cached document.
    receipt?.remove('document');
    await lookup(reference, receiptBranch: scope);
    if (!mounted) return;
    final document = receipt?['document'];
    if (document is! Map<String, dynamic>) {
      message = 'This transaction does not have a printable customer receipt.';
      return;
    }
    try {
      await ReceiptPrinting.open(document);
      if (mounted) {
        message = 'Print dialog opened. Select a printer and check the output.';
      }
    } catch (_) {
      if (mounted) {
        message = 'Printing is unavailable or a print dialog is already open. The sale is unchanged.';
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final blocked = busy || pending != null;
    final document = receipt?['document'];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (busy) const LinearProgressIndicator(),
        if (message.isNotEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 10),
            child: Text(message),
          ),
        if (pending != null)
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text(
                    'Unresolved cash checkout',
                    style: TextStyle(fontWeight: FontWeight.bold),
                  ),
                  const Text('Do not create a second sale.'),
                  SelectableText(str(pending!['key'])),
                  OutlinedButton(
                    onPressed: busy
                        ? null
                        : () => run(() => settle(recover: true)),
                    child: const Text('Check recorded sale'),
                  ),
                  OutlinedButton(
                    onPressed: busy || attempt == null
                        ? null
                        : () => run(() => settle(recover: false, retry: true)),
                    child: const Text('Retry original request'),
                  ),
                ],
              ),
            ),
          ),
        if (widget.retail)
          Wrap(
            spacing: 8,
            children: [
              ChoiceChip(
                label: const Text('New sale'),
                selected: !history,
                onSelected: blocked
                    ? null
                    : (_) => run(() => switchHistory(false)),
              ),
              ChoiceChip(
                label: const Text('Transactions'),
                selected: history,
                onSelected: blocked
                    ? null
                    : (_) => run(() => switchHistory(true)),
              ),
            ],
          ),
        DropdownButtonFormField<String>(
          key: ValueKey(branch),
          initialValue: branch,
          isExpanded: true,
          decoration: const InputDecoration(labelText: 'Branch'),
          items: branches
              .map(
                (b) => DropdownMenuItem(
                  value: b['id'] as String,
                  child: Text(str(b['name']), overflow: TextOverflow.ellipsis),
                ),
              )
              .toList(),
          onChanged: blocked
              ? null
              : (value) => run(() async {
                  branch = value;
                  cart.clear();
                  await load();
                }),
        ),
        const SizedBox(height: 12),
        if (widget.retail && receipt != null)
          Card(
            key: transactionDetailsKey,
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'Transaction details',
                    style: TextStyle(fontWeight: FontWeight.bold),
                  ),
                  SelectableText(str(receipt!['ref'])),
                  Text(
                    '${amount(receipt!['amount'])} · ${str(receipt!['status'])}',
                  ),
                  if (receipt!['payment'] != null)
                    Text(switch (receipt!['payment']) {
                      'CASH_RECORDED' =>
                        'Cash recorded; reconcile with drawer.',
                      'ELECTRONIC_REVIEW' =>
                        'Electronic payment requires review.',
                      'REVERSAL_REVIEW' =>
                        'Reversal or refund requires review.',
                      _ => 'Supporting records require review.',
                    })
                  else
                    OutlinedButton(
                      onPressed: busy
                          ? null
                          : () {
                              final reference = str(receipt!['ref']);
                              final scope = str(receipt!['branch']);
                              run(
                                () => lookup(reference, receiptBranch: scope),
                              );
                            },
                      child: const Text('Verify transaction'),
                    ),
                  if (document is Map<String, dynamic>) ...[
                    const Divider(),
                    const Text(
                      'Customer receipt',
                      style: TextStyle(fontWeight: FontWeight.bold),
                    ),
                    Text(str(document['companyName'])),
                    Text(str(document['branchName'])),
                    Text('Issued (UTC): ${str(document['issuedAt'])}'),
                    for (final line
                        in document['items'] as List<Map<String, dynamic>>)
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: Text(str(line['name'])),
                        subtitle: Text(
                          "${line['quantity']} × ${amount(line['unitPrice'])}",
                        ),
                        trailing: Text(amount(line['total'])),
                      ),
                    Text('Subtotal: ${amount(document['subtotal'])}'),
                    if ((document['discount'] as int) > 0)
                      Text('Discount: ${amount(document['discount'])}'),
                    Text('Tax: ${amount(document['tax'])}'),
                    Text(
                      'Total: ${amount(document['total'])}',
                      style: const TextStyle(fontWeight: FontWeight.bold),
                    ),
                    const Text('Customer copy, not a tax invoice.'),
                    if (!kIsWeb &&
                        defaultTargetPlatform == TargetPlatform.android)
                      OutlinedButton.icon(
                        onPressed: blocked ? null : () => run(printReceipt),
                        icon: const Icon(Icons.print_outlined),
                        label: const Text('Print customer receipt'),
                      ),
                    if (receipt?['guestNoticeAvailable'] == true &&
                        receipt?['guestNoticeStatus'] == null)
                      GuestReceiptNoticeForm(
                        key: ValueKey(receipt?['ref']),
                        busy: blocked,
                        onSend: (phone) => run(() => sendGuestNotice(phone)),
                      ),
                    if (receipt?['guestNoticeStatus'] != null)
                      Text(
                        receipt?['guestNoticeStatus'] == 'ACCEPTED'
                            ? 'SMS accepted by provider; delivery not confirmed.'
                            : 'Guest SMS already reserved or unconfirmed.',
                      ),
                  ],
                ],
              ),
            ),
          ),
        if (branch != null) ...[
          if (widget.retail && !history)
            TextField(
              controller: search,
              enabled: !blocked,
              maxLength: 80,
              decoration: const InputDecoration(
                labelText: 'Product or SKU search',
              ),
            ),
          OutlinedButton(
            onPressed: blocked
                ? null
                : () => run(history ? loadTransactions : load),
            child: Text(
              widget.retail
                  ? history
                        ? 'Refresh transactions'
                        : 'Refresh products'
                  : 'Refresh stock',
            ),
          ),
          if (widget.retail && !history) ...[
            if (products.isEmpty && !busy)
              const Text('No matching active products returned.'),
            if (products.isNotEmpty)
              ExpansionTile(
                title: Text('Catalog (${products.length})'),
                children: [
                  for (final p in products.take(100))
                    ListTile(
                      title: Text(str(p['name'])),
                      subtitle: Text(
                        '${str(p['sku'])} · ${amount(p['amount'])}',
                      ),
                    ),
                ],
              ),
            if (checkout && canSell && ready) ...[
              const SizedBox(height: 12),
              Text(
                'Cash checkout',
                style: Theme.of(context).textTheme.titleLarge,
              ),
              if (drawers.isEmpty)
                const Text(
                  'Open an authorized retail cash session before recording a cash sale.',
                ),
              DropdownButtonFormField<String>(
                key: ValueKey(drawer),
                initialValue: drawer,
                isExpanded: true,
                decoration: const InputDecoration(labelText: 'Cash drawer'),
                items: drawers
                    .map(
                      (d) => DropdownMenuItem(
                        value: d['id'] as String,
                        child: Text(
                          str(d['name']),
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    )
                    .toList(),
                onChanged: blocked
                    ? null
                    : (v) => setState(() {
                        drawer = v;
                        invalidate();
                      }),
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<String>(
                key: ValueKey(product),
                initialValue: products.any((p) => p['id'] == product)
                    ? product
                    : null,
                isExpanded: true,
                decoration: const InputDecoration(labelText: 'Product'),
                items: products
                    .map(
                      (p) => DropdownMenuItem(
                        value: p['id'] as String,
                        child: Text(
                          str(p['name']),
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    )
                    .toList(),
                onChanged: blocked ? null : (v) => setState(() => product = v),
              ),
              TextField(
                controller: quantity,
                enabled: !blocked,
                keyboardType: TextInputType.number,
                decoration: const InputDecoration(labelText: 'Quantity'),
              ),
              OutlinedButton(
                onPressed: blocked || product == null
                    ? null
                    : () => setState(() {
                        final n = int.tryParse(quantity.text);
                        if (n == null ||
                            n < 1 ||
                            n > 10000 ||
                            cart.length >= 40 ||
                            cart.containsKey(product)) {
                          message =
                              'Enter a unique product and a valid quantity.';
                          return;
                        }
                        cart[product!] = n;
                        product = null;
                        quantity.text = '1';
                        invalidate();
                      }),
                child: const Text('Add item'),
              ),
              for (final item in cart.entries)
                ListTile(
                  title: Text(
                    str(
                      products.firstWhere(
                        (p) => p['id'] == item.key,
                        orElse: () => {'name': item.key},
                      )['name'],
                    ),
                  ),
                  subtitle: Text('Quantity ${item.value}'),
                  trailing: IconButton(
                    tooltip: 'Remove item',
                    onPressed: blocked
                        ? null
                        : () => setState(() {
                            cart.remove(item.key);
                            invalidate();
                          }),
                    icon: const Icon(Icons.delete_outline),
                  ),
                ),
              FilledButton(
                onPressed: blocked || drawer == null || cart.isEmpty
                    ? null
                    : () => run(review),
                child: const Text('Review server quote'),
              ),
              if (quote != null) ...[
                Text(
                  amount(quote!['total']),
                  style: Theme.of(context).textTheme.headlineSmall,
                ),
                for (final line
                    in quote!['lines'] as List<Map<String, dynamic>>)
                  ListTile(
                    title: Text(str(line['name'])),
                    subtitle: Text('Quantity ${line['quantity']}'),
                    trailing: Text(amount(line['amount'])),
                  ),
                if (linkAvailable)
                  CheckboxListTile(
                    value: link,
                    onChanged: blocked
                        ? null
                        : (v) => setState(() {
                            link = v == true;
                            received = false;
                            if (!link) phone.clear();
                          }),
                    title: const Text('Customer requests an account receipt'),
                  ),
                if (link)
                  TextField(
                    controller: phone,
                    enabled: !blocked,
                    keyboardType: TextInputType.phone,
                    maxLength: 13,
                    onChanged: (_) => setState(() => received = false),
                    decoration: const InputDecoration(
                      labelText: 'Customer phone (+256 format)',
                    ),
                  ),
                CheckboxListTile(
                  value: received,
                  onChanged: blocked
                      ? null
                      : (v) => setState(() => received = v == true),
                  title: Text(
                    'I physically received ${amount(quote!['total'])} in cash.',
                  ),
                ),
                FilledButton(
                  onPressed:
                      blocked ||
                          !received ||
                          (link &&
                              !RegExp(r'^\+256[0-9]{9}$')
                                  .hasMatch(phone.text.trim()))
                      ? null
                      : () => run(() => settle(recover: false)),
                  child: const Text('Record cash sale'),
                ),
              ],
            ],
          ] else if (widget.retail && history) ...[
            if (historyLoaded && records.isEmpty && !busy)
              const Text('No recent transactions returned.'),
            if (!historyLoaded && !busy)
              const Text('Refresh to load transaction history.'),
            for (final r in records)
              ListTile(
                leading: const Icon(Icons.point_of_sale_outlined),
                title: Text(str(r['ref'])),
                subtitle: Text('${amount(r['amount'])} · ${str(r['status'])}'),
                trailing: const Icon(Icons.chevron_right),
                onTap: busy ? null : () => run(() => lookup(str(r['ref']))),
              ),
          ] else ...[
            if (records.isEmpty && !busy)
              const Text('No stock records returned.'),
            for (final r in records)
              ListTile(
                title: Text(str(r['name'])),
                subtitle: Text('${str(r['sku'])} · ${str(r['location'])}'),
                trailing: Text('${r['quantity'] is int ? r['quantity'] : '—'}'),
              ),
          ],
        ],
      ],
    );
  }
}
