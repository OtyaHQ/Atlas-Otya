import 'package:material_ui/material_ui.dart';

import '../../auth/data/oid_auth_repository.dart';
import 'workspace_shell.dart';

class WorkspaceAccessGate extends StatefulWidget {
  const WorkspaceAccessGate({
    required this.session,
    required this.authRepository,
    required this.onSignOut,
    required this.onAcceptInvitation,
    super.key,
  });

  final OpointSession session;
  final OpointSessionRepository authRepository;
  final VoidCallback onSignOut;
  final Future<OpointSession> Function(String token) onAcceptInvitation;

  @override
  State<WorkspaceAccessGate> createState() => _WorkspaceAccessGateState();
}

class _WorkspaceAccessGateState extends State<WorkspaceAccessGate> {
  String? _selectedCompanyId;

  @override
  Widget build(BuildContext context) {
    final memberships = widget.session.memberships;
    if (memberships.isEmpty) {
      return _NoCompanyAccess(
        session: widget.session,
        onSignOut: widget.onSignOut,
        onAcceptInvitation: widget.onAcceptInvitation,
      );
    }

    final selected = memberships.firstWhere(
      (item) => item.companyId == _selectedCompanyId,
      orElse: () => memberships.first,
    );
    return WorkspaceShell(
      companyName: selected.companyName,
      role: selected.role,
      email: widget.session.email,
      identitySubject: widget.session.userId,
      authRepository: widget.authRepository,
      memberships: memberships,
      selectedCompanyId: selected.companyId,
      onCompanyChanged: (value) {
        setState(() => _selectedCompanyId = value);
      },
      onSignOut: widget.onSignOut,
    );
  }
}

class _NoCompanyAccess extends StatefulWidget {
  const _NoCompanyAccess({
    required this.session,
    required this.onSignOut,
    required this.onAcceptInvitation,
  });

  final OpointSession session;
  final VoidCallback onSignOut;
  final Future<OpointSession> Function(String token) onAcceptInvitation;

  @override
  State<_NoCompanyAccess> createState() => _NoCompanyAccessState();
}

class _NoCompanyAccessState extends State<_NoCompanyAccess> {
  final _tokenController = TextEditingController();
  bool _submitting = false;
  String? _error;
  String? _notice;

  @override
  void dispose() {
    _tokenController.dispose();
    super.dispose();
  }

  Future<void> _acceptInvitation() async {
    final token = _tokenController.text.trim().toLowerCase();
    if (!RegExp(r'^[a-f0-9]{64}$').hasMatch(token)) {
      setState(
        () => _error = 'Enter the complete 64-character invitation code.',
      );
      return;
    }

    setState(() {
      _submitting = true;
      _error = null;
      _notice = null;
    });

    try {
      await widget.onAcceptInvitation(token);
      if (!mounted) return;
      setState(() {
        _tokenController.clear();
        _notice = 'Invitation accepted. Your company Owner or Admin must activate your membership before you can access operations.';
      });
    } on OpointAuthException catch (error) {
      if (!mounted) return;
      setState(() => _error = error.message);
    } catch (_) {
      if (!mounted) return;
      setState(
        () =>
            _error = 'The invitation could not be accepted. Please try again.',
      );
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final session = widget.session;
    final hasPending = session.pendingMemberships.isNotEmpty;

    return Scaffold(
      appBar: AppBar(
        title: const Text('Atlas access'),
        actions: [
          TextButton.icon(
            onPressed: widget.onSignOut,
            icon: const Icon(Icons.logout_outlined),
            label: const Text('Sign out'),
          ),
          const SizedBox(width: 8),
        ],
      ),
      body: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 620),
            child: Card(
              elevation: 0,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(22),
                side: BorderSide(color: colors.outlineVariant),
              ),
              child: Padding(
                padding: const EdgeInsets.all(26),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(
                      hasPending
                          ? Icons.hourglass_top_rounded
                          : Icons.business_outlined,
                      color: colors.primary,
                      size: 32,
                    ),
                    const SizedBox(height: 18),
                    Text(
                      hasPending
                          ? 'Your company invitation is awaiting activation'
                          : 'No company access is linked to this Otya ID',
                      style: theme.textTheme.headlineSmall?.copyWith(
                        fontWeight: FontWeight.w800,
                        letterSpacing: -0.4,
                      ),
                    ),
                    const SizedBox(height: 10),
                    Text(
                      session.emailVerified
                          ? 'Signed in as ${session.email}. Atlas only shows company records after an Owner or Admin invites this verified email and activates the membership.'
                          : 'Signed in as ${session.email}. Verify this email in your Otya Account, then ask your company Owner or Admin to invite the same address.',
                      style: theme.textTheme.bodyMedium?.copyWith(
                        color: colors.onSurfaceVariant,
                        height: 1.55,
                      ),
                    ),
                    const SizedBox(height: 22),
                    Text(
                      'Accept a company invitation',
                      style: theme.textTheme.titleMedium?.copyWith(
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      'Paste the one-time code sent to this verified email. '
                      'Your membership remains pending until the company Owner or Admin activates it.',
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: colors.onSurfaceVariant,
                        height: 1.5,
                      ),
                    ),
                    const SizedBox(height: 14),
                    TextField(
                      controller: _tokenController,
                      enabled: session.emailVerified && !_submitting,
                      maxLength: 64,
                      autocorrect: false,
                      enableSuggestions: false,
                      keyboardType: TextInputType.visiblePassword,
                      textInputAction: TextInputAction.done,
                      onChanged: (value) {
                        final normalized = value.toLowerCase().replaceAll(
                          RegExp(r'[^a-f0-9]'),
                          '',
                        );
                        setState(() {
                          _error = null;
                          _notice = null;
                          if (normalized != value) {
                            _tokenController.value = TextEditingValue(
                              text: normalized,
                              selection: TextSelection.collapsed(
                                offset: normalized.length,
                              ),
                            );
                          }
                        });
                      },
                      onSubmitted: (_) => _acceptInvitation(),
                      decoration: const InputDecoration(
                        labelText: '64-character invitation code',
                        hintText: 'Paste the code from your invitation email',
                        prefixIcon: Icon(Icons.key_outlined),
                        counterText: '',
                      ),
                    ),
                    if (_error != null) ...[
                      const SizedBox(height: 10),
                      Text(
                        _error!,
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: colors.error,
                          height: 1.4,
                        ),
                      ),
                    ],
                    if (_notice != null) ...[
                      const SizedBox(height: 10),
                      Text(
                        _notice!,
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: colors.primary,
                          height: 1.4,
                        ),
                      ),
                    ],
                    const SizedBox(height: 12),
                    SizedBox(
                      width: double.infinity,
                      child: FilledButton(
                        onPressed:
                            session.emailVerified &&
                                !_submitting &&
                                _tokenController.text.length == 64
                            ? _acceptInvitation
                            : null,
                        child: Padding(
                          padding: const EdgeInsets.symmetric(vertical: 12),
                          child: _submitting
                              ? const SizedBox(
                                  width: 18,
                                  height: 18,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                  ),
                                )
                              : const Text('Accept invitation'),
                        ),
                      ),
                    ),
                    if (hasPending) ...[
                      const SizedBox(height: 22),
                      Text(
                        'Pending memberships',
                        style: theme.textTheme.titleSmall?.copyWith(
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(height: 8),
                      for (final membership in session.pendingMemberships)
                        ListTile(
                          contentPadding: EdgeInsets.zero,
                          leading: const Icon(Icons.apartment_outlined),
                          title: Text(membership.companyName),
                          subtitle: Text(
                            '${membership.role} · Awaiting Owner/Admin activation',
                          ),
                        ),
                    ],
                    const SizedBox(height: 14),
                    Text(
                      'Your Otya ID is a personal identity. It does not '
                      'automatically grant access to a company, branch, '
                      'employee role or financial operation.',
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: colors.onSurfaceVariant,
                        height: 1.5,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class BrowserSessionPendingScreen extends StatelessWidget {
  const BrowserSessionPendingScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;

    return Scaffold(
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 540),
            child: Card(
              elevation: 0,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(22),
                side: BorderSide(color: colors.outlineVariant),
              ),
              child: Padding(
                padding: const EdgeInsets.all(26),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(
                      Icons.security_outlined,
                      size: 34,
                      color: colors.primary,
                    ),
                    const SizedBox(height: 18),
                    Text(
                      'Secure browser sign-in is being prepared',
                      style: theme.textTheme.headlineSmall?.copyWith(
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 10),
                    Text(
                      'The browser workspace will use an OEnd-managed, '
                      'HttpOnly session on opoint.otya.site. Browser tokens '
                      'will not be stored in local storage or exposed to '
                      'page scripts. Use the Atlas Android app while this '
                      'session boundary is completed.',
                      style: theme.textTheme.bodyMedium?.copyWith(
                        color: colors.onSurfaceVariant,
                        height: 1.55,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

