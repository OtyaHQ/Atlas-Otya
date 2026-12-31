import 'package:material_ui/material_ui.dart';

import '../../../app/otya_brand.dart';
import '../../auth/data/oid_auth_repository.dart';
import '../domain/workspace_section.dart';
import '../data/atlas_staff_api.dart';
import 'staff_operations_panel.dart';

class WorkspaceShell extends StatefulWidget {
  const WorkspaceShell({
    required this.companyName,
    required this.role,
    required this.email,
    required this.authRepository,
    required this.memberships,
    required this.selectedCompanyId,
    required this.onCompanyChanged,
    required this.onSignOut,
    this.identitySubject = "",
    super.key,
  });

  final String companyName;
  final String role;
  final String email;
  final String identitySubject;
  final OpointSessionRepository authRepository;
  final List<OpointMembership> memberships;
  final String selectedCompanyId;
  final ValueChanged<String> onCompanyChanged;
  final VoidCallback onSignOut;

  @override
  State<WorkspaceShell> createState() => _WorkspaceShellState();
}

class _WorkspaceShellState extends State<WorkspaceShell> {
  WorkspaceSection _selectedSection = WorkspaceSection.overview;

  List<WorkspaceSection> get allowed => staffSections(widget.role);
  void _selectSection(WorkspaceSection section) {
    if (allowed.contains(section)) setState(() => _selectedSection = section);
  }

  @override
  void didUpdateWidget(covariant WorkspaceShell oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.selectedCompanyId != widget.selectedCompanyId ||
        !allowed.contains(_selectedSection)) {
      _selectedSection = WorkspaceSection.overview;
    }
  }

  @override
  Widget build(BuildContext context) {
    final isWide = MediaQuery.sizeOf(context).width >= 1040;
    final sections = allowed;
    final quickNav = sections
        .where(
          (s) => [
            WorkspaceSection.overview,
            WorkspaceSection.retail,
            WorkspaceSection.inventory,
            WorkspaceSection.mobileMoney,
            WorkspaceSection.settings,
          ].contains(s),
        )
        .toList();

    return Scaffold(
      appBar: AppBar(
        titleSpacing: isWide ? 24 : null,
        title: _OpointWordmark(companyName: widget.companyName),
        actions: [
          if (isWide && widget.memberships.length > 1)
            _CompanyPicker(
              memberships: widget.memberships,
              selectedCompanyId: widget.selectedCompanyId,
              onChanged: widget.onCompanyChanged,
            ),
          if (isWide)
            Padding(
              padding: const EdgeInsets.only(right: 8),
              child: _BuildStatus(role: widget.role),
            ),
          IconButton(
            onPressed: widget.onSignOut,
            tooltip: 'Sign out',
            icon: const Icon(Icons.logout_outlined),
          ),
          const SizedBox(width: 8),
        ],
      ),
      drawer: isWide
          ? null
          : Drawer(
              child: SafeArea(
                child: _MobileNavigation(
                  companyName: widget.companyName,
                  role: widget.role,
                  memberships: widget.memberships,
                  selectedCompanyId: widget.selectedCompanyId,
                  onCompanyChanged: widget.onCompanyChanged,
                  selected: _selectedSection,
                  onSelected: (section) {
                    Navigator.of(context).pop();
                    _selectSection(section);
                  },
                ),
              ),
            ),
      bottomNavigationBar: !isWide && quickNav.contains(_selectedSection)
          ? NavigationBar(
              selectedIndex: quickNav.indexOf(_selectedSection),
              onDestinationSelected: (i) => _selectSection(quickNav[i]),
              destinations: [
                for (final s in quickNav)
                  NavigationDestination(
                    icon: Icon(s.icon),
                    label: s == WorkspaceSection.overview
                        ? "Home"
                        : s == WorkspaceSection.settings
                        ? "Account"
                        : s == WorkspaceSection.mobileMoney
                        ? "Agency"
                        : s.label,
                  ),
              ],
            )
          : null,
      body: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (isWide)
            _DesktopNavigation(
              selected: _selectedSection,
              onSelected: _selectSection,
              sections: sections,
            ),
          Expanded(
            child: _WorkspaceContent(
              key: ValueKey(
                '${widget.selectedCompanyId}:${_selectedSection.name}',
              ),
              section: _selectedSection,
              identitySubject: widget.identitySubject,
              sections: sections,
              onSelected: _selectSection,
              companyName: widget.companyName,
              role: widget.role,
              email: widget.email,
              companyId: widget.selectedCompanyId,
              authRepository: widget.authRepository,
            ),
          ),
        ],
      ),
    );
  }
}

List<WorkspaceSection> staffSections(String role) {
  const management = ['OWNER', 'ADMIN', 'MANAGER'];
  return [
    WorkspaceSection.overview,
    if ([...management, 'CASHIER'].contains(role)) WorkspaceSection.retail,
    if ([...management, 'CASHIER'].contains(role)) WorkspaceSection.inventory,
    if ([...management, 'AGENT', 'ACCOUNTANT', 'AUDITOR'].contains(role))
      WorkspaceSection.mobileMoney,
    if (management.contains(role)) WorkspaceSection.people,
    if ([...management, 'ACCOUNTANT', 'AUDITOR'].contains(role))
      WorkspaceSection.finance,
    if ([...management, 'ACCOUNTANT', 'AUDITOR'].contains(role))
      WorkspaceSection.reports,
    WorkspaceSection.settings,
  ];
}

// Main screen shows daily work only. Full role-filtered navigation keeps
// administration, reports and account settings accessible when needed.
List<WorkspaceSection> staffHomeSections(List<WorkspaceSection> sections) {
  return sections
      .where(
        (section) => const [
          WorkspaceSection.retail,
          WorkspaceSection.inventory,
          WorkspaceSection.mobileMoney,
        ].contains(section),
      )
      .toList();
}

class _StaffHomeTiles extends StatelessWidget {
  const _StaffHomeTiles({required this.sections, required this.onSelected});
  final List<WorkspaceSection> sections;
  final ValueChanged<WorkspaceSection> onSelected;
  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return LayoutBuilder(
      builder: (context, constraints) {
        final columns = constraints.maxWidth >= 720 ? 3 : 2;
        final width = (constraints.maxWidth - (columns - 1) * 12) / columns;
        return Wrap(
          spacing: 12,
          runSpacing: 12,
          children: [
            for (final s in staffHomeSections(sections))
              SizedBox(
                width: width,
                child: Card(
                  child: InkWell(
                    borderRadius: BorderRadius.circular(16),
                    onTap: () => onSelected(s),
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Icon(
                            s.icon,
                            color: theme.colorScheme.primary,
                            size: 28,
                          ),
                          const SizedBox(height: 12),
                          Text(
                            s.label,
                            style: theme.textTheme.titleMedium?.copyWith(
                              fontWeight: FontWeight.w700,
                            ),
                            maxLines: 2,
                          ),
                          const SizedBox(height: 4),
                          Text(
                            s == WorkspaceSection.retail
                                ? 'Start a sale'
                                : s == WorkspaceSection.inventory
                                ? 'Stock records'
                                : s == WorkspaceSection.mobileMoney
                                ? 'Agency records'
                                : 'Stock records',
                            style: theme.textTheme.bodySmall,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
          ],
        );
      },
    );
  }
}

class _CompanyPicker extends StatelessWidget {
  const _CompanyPicker({
    required this.memberships,
    required this.selectedCompanyId,
    required this.onChanged,
  });

  final List<OpointMembership> memberships;
  final String selectedCompanyId;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    return ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 240),
      child: Padding(
        padding: const EdgeInsets.only(right: 10),
        child: DropdownButtonHideUnderline(
          child: DropdownButton<String>(
            value:
                memberships.any((item) => item.companyId == selectedCompanyId)
                ? selectedCompanyId
                : memberships.first.companyId,
            isExpanded: true,
            items: [
              for (final membership in memberships)
                DropdownMenuItem(
                  value: membership.companyId,
                  child: Text(
                    membership.companyName,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
            ],
            onChanged: (value) {
              if (value != null) onChanged(value);
            },
          ),
        ),
      ),
    );
  }
}

class _OpointWordmark extends StatelessWidget {
  const _OpointWordmark({this.companyName});

  final String? companyName;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;

    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        const OtyaBrandMark(size: 34),
        const SizedBox(width: 11),
        Flexible(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                'Atlas',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.titleMedium?.copyWith(
                  fontWeight: FontWeight.w800,
                  letterSpacing: -0.3,
                ),
              ),
              Text(
                companyName == null || companyName!.isEmpty
                    ? 'BY OTYA · BUSINESS WORKSPACE'
                    : companyName!,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.labelSmall?.copyWith(
                  color: colors.onSurfaceVariant,
                  letterSpacing: 0.8,
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _BuildStatus extends StatelessWidget {
  const _BuildStatus({required this.role});

  final String role;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: colors.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(99),
      ),
      child: Text(
        role,
        style: Theme.of(context).textTheme.labelSmall?.copyWith(
          color: colors.onSurfaceVariant,
          fontWeight: FontWeight.w600,
        ),
      ),
    );
  }
}

class _DesktopNavigation extends StatelessWidget {
  const _DesktopNavigation({
    required this.selected,
    required this.onSelected,
    required this.sections,
  });
  final List<WorkspaceSection> sections;

  final WorkspaceSection selected;
  final ValueChanged<WorkspaceSection> onSelected;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;

    return Container(
      width: 232,
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border(
          right: BorderSide(
            color: colors.outlineVariant.withValues(alpha: 0.7),
          ),
        ),
      ),
      padding: const EdgeInsets.symmetric(vertical: 18),
      child: NavigationRail(
        extended: true,
        minExtendedWidth: 220,
        selectedIndex: sections.indexOf(selected),
        onDestinationSelected: (index) => onSelected(sections[index]),
        backgroundColor: colors.surface,
        destinations: [
          for (final section in sections)
            NavigationRailDestination(
              icon: Icon(section.icon),
              selectedIcon: Icon(section.icon),
              label: Text(section.label),
            ),
        ],
      ),
    );
  }
}

class _MobileNavigation extends StatelessWidget {
  const _MobileNavigation({
    required this.selected,
    required this.onSelected,
    required this.companyName,
    required this.role,
    required this.memberships,
    required this.selectedCompanyId,
    required this.onCompanyChanged,
  });

  final String companyName;
  final String role;
  final List<OpointMembership> memberships;
  final String selectedCompanyId;
  final ValueChanged<String> onCompanyChanged;
  final WorkspaceSection selected;
  final ValueChanged<WorkspaceSection> onSelected;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;

    return ListView(
      padding: EdgeInsets.zero,
      children: [
        Container(
          color: colors.surfaceContainerLow,
          padding: const EdgeInsets.fromLTRB(20, 24, 20, 22),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _OpointWordmark(companyName: companyName),
              const SizedBox(height: 12),
              _BuildStatus(role: role),
              if (memberships.length > 1) ...[
                const SizedBox(height: 12),
                const Text('Company'),
                _CompanyPicker(
                  memberships: memberships,
                  selectedCompanyId: selectedCompanyId,
                  onChanged: onCompanyChanged,
                ),
              ],
            ],
          ),
        ),
        const SizedBox(height: 10),
        for (final section in staffSections(role))
          ListTile(
            leading: Icon(section.icon),
            title: Text(section.label),
            selected: selected == section,
            onTap: () => onSelected(section),
          ),
      ],
    );
  }
}

class _WorkspaceContent extends StatelessWidget {
  const _WorkspaceContent({
    super.key,
    required this.section,
    required this.identitySubject,
    required this.sections,
    required this.onSelected,
    required this.companyName,
    required this.role,
    required this.email,
    required this.companyId,
    required this.authRepository,
  });

  final WorkspaceSection section;
  final String identitySubject;
  final List<WorkspaceSection> sections;
  final ValueChanged<WorkspaceSection> onSelected;
  final String companyName;
  final String role;
  final String email;
  final String companyId;
  final OpointSessionRepository authRepository;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;

    return SingleChildScrollView(
      padding: EdgeInsets.all(MediaQuery.sizeOf(context).width < 600 ? 16 : 24),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 1120),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                section == WorkspaceSection.overview
                    ? 'Welcome to Atlas'
                    : section.title,
                style: theme.textTheme.headlineMedium?.copyWith(
                  fontWeight: FontWeight.w800,
                  letterSpacing: -0.8,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                section == WorkspaceSection.overview
                    ? '$companyName · $role · $email'
                    : section.description,
                style: theme.textTheme.bodyLarge?.copyWith(
                  color: colors.onSurfaceVariant,
                ),
              ),
              const SizedBox(height: 26),
              if (section == WorkspaceSection.overview) ...[
                _StaffHomeTiles(sections: sections, onSelected: onSelected),
                const SizedBox(height: 18),
                _AccessBoundaryCard(section: section, companyName: companyName),
              ] else if ([
                    WorkspaceSection.retail,
                    WorkspaceSection.inventory,
                  ].contains(section) &&
                  authRepository is AtlasStaffOperationsProvider)
                StaffOperationsPanel(
                  api:
                      (authRepository as AtlasStaffOperationsProvider).staffApi,
                  companyId: companyId,
                  identitySubject: identitySubject,
                  role: role,
                  retail: section == WorkspaceSection.retail,
                )
              else if (section == WorkspaceSection.mobileMoney)
                _AgencyHistoryCard(
                  key: ValueKey(companyId),
                  companyId: companyId,
                  repository: authRepository,
                )
              else if (section != WorkspaceSection.settings) ...[
                if (authRepository is! AtlasStaffOperationsProvider)
                  _AccessBoundaryCard(
                    section: section,
                    companyName: companyName,
                  ),
                _SectionPlaceholder(section: section),
              ],
              if (section == WorkspaceSection.settings) ...[
                const SizedBox(height: 18),
                _OpointPhoneVerificationCard(
                  companyId: companyId,
                  repository: authRepository,
                ),
                const ExpansionTile(
                  title: Text('How Atlas protects your work'),
                  children: [_WorkspacePrinciples()],
                ),
              ],
              const SizedBox(height: 32),
            ],
          ),
        ),
      ),
    );
  }
}

class _AccessBoundaryCard extends StatelessWidget {
  const _AccessBoundaryCard({required this.section, required this.companyName});

  final WorkspaceSection section;
  final String companyName;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;

    return Card(
      elevation: 0,
      color: colors.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(18),
        side: BorderSide(color: colors.outlineVariant),
      ),
      child: Padding(
        padding: const EdgeInsets.all(22),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Container(
              width: 44,
              height: 44,
              decoration: BoxDecoration(
                color: colors.primaryContainer,
                borderRadius: BorderRadius.circular(13),
              ),
              child: Icon(
                Icons.verified_user_outlined,
                color: colors.onPrimaryContainer,
              ),
            ),
            const SizedBox(width: 16),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    section == WorkspaceSection.overview
                        ? 'Company access verified'
                        : 'Live business data is not connected yet',
                    style: theme.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    'Your Otya ID is signed in and Atlas has confirmed your company membership. '
                    'Your access determines which $companyName operations Atlas can show. '
                    'No sample balances, staff records or transactions are shown.',
                    style: theme.textTheme.bodyMedium?.copyWith(
                      color: colors.onSurfaceVariant,
                      height: 1.5,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _WorkspacePrinciples extends StatelessWidget {
  const _WorkspacePrinciples();

  @override
  Widget build(BuildContext context) {
    final items = <(IconData, String, String)>[
      (
        Icons.apartment_outlined,
        'Company-scoped',
        'Each company and branch is isolated by server-side access checks.',
      ),
      (
        Icons.policy_outlined,
        'Server-authorised',
        'The API owns role, financial and approval decisions.',
      ),
      (
        Icons.sync_outlined,
        'Safe offline drafts',
        'Pending work is never shown as posted or paid before server confirmation.',
      ),
    ];

    return LayoutBuilder(
      builder: (context, constraints) {
        final columns = constraints.maxWidth >= 760 ? 3 : 1;
        final itemWidth = columns == 1
            ? constraints.maxWidth
            : (constraints.maxWidth - 24 * (columns - 1)) / columns;

        return Wrap(
          spacing: 24,
          runSpacing: 16,
          children: [
            for (final item in items)
              SizedBox(
                width: itemWidth,
                child: _PrincipleCard(
                  icon: item.$1,
                  title: item.$2,
                  description: item.$3,
                ),
              ),
          ],
        );
      },
    );
  }
}

class _PrincipleCard extends StatelessWidget {
  const _PrincipleCard({
    required this.icon,
    required this.title,
    required this.description,
  });

  final IconData icon;
  final String title;
  final String description;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;

    return Card(
      elevation: 0,
      color: colors.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: BorderSide(color: colors.outlineVariant),
      ),
      child: Padding(
        padding: const EdgeInsets.all(18),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, color: colors.primary, size: 23),
            const SizedBox(height: 14),
            Text(
              title,
              style: theme.textTheme.titleSmall?.copyWith(
                fontWeight: FontWeight.w700,
              ),
            ),
            const SizedBox(height: 7),
            Text(
              description,
              style: theme.textTheme.bodySmall?.copyWith(
                color: colors.onSurfaceVariant,
                height: 1.45,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _AgencyHistoryCard extends StatefulWidget {
  const _AgencyHistoryCard({
    required this.companyId,
    required this.repository,
    super.key,
  });

  final String companyId;
  final OpointSessionRepository repository;

  @override
  State<_AgencyHistoryCard> createState() => _AgencyHistoryCardState();
}

class _AgencyHistoryCardState extends State<_AgencyHistoryCard> {
  late Future<List<AgencyHistoryRecord>> _records;

  Future<List<AgencyHistoryRecord>> _load() {
    final repository = widget.repository;
    if (repository is AgencyHistoryRepository) {
      final agency = repository as AgencyHistoryRepository;
      return agency.loadAgencyHistory(companyId: widget.companyId);
    }
    return Future.error(
      const OpointAuthException(
        'Agency history is unavailable for this client.',
      ),
    );
  }

  @override
  void initState() {
    super.initState();
    _records = _load();
  }

  @override
  void didUpdateWidget(covariant _AgencyHistoryCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.companyId != widget.companyId ||
        oldWidget.repository != widget.repository) {
      _records = _load();
    }
  }

  String _label(String code) => code.replaceAll('_', ' ');

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Agency history', style: theme.textTheme.titleLarge),
            const SizedBox(height: 8),
            const Text(
              'Read-only company records. Atlas cannot send money, issue cash payouts or verify provider balances from this screen.',
            ),
            const SizedBox(height: 12),
            TextButton(
              onPressed: () => setState(() => _records = _load()),
              child: const Text('Refresh records'),
            ),
            FutureBuilder<List<AgencyHistoryRecord>>(
              future: _records,
              builder: (context, snapshot) {
                if (snapshot.connectionState != ConnectionState.done) {
                  return const LinearProgressIndicator();
                }
                if (snapshot.hasError) {
                  return Text(
                    snapshot.error is OpointAuthException
                        ? (snapshot.error as OpointAuthException).message
                        : 'Agency records are temporarily unavailable.',
                  );
                }
                final records = snapshot.data ?? const <AgencyHistoryRecord>[];
                if (records.isEmpty) {
                  return const Text(
                    'No agency records are available for this company and access scope.',
                  );
                }
                return Column(
                  children: [
                    for (final record in records)
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: Text(
                          '${_label(record.operationType)} • UGX ${record.amount}',
                        ),
                        subtitle: Text(
                          '${_label(record.provider)}\nRecorded status: ${_label(record.status)}${record.recordingMode.isEmpty ? '' : ' · ${_label(record.recordingMode)}'}',
                        ),
                        isThreeLine: true,
                      ),
                  ],
                );
              },
            ),
          ],
        ),
      ),
    );
  }
}

class _SectionPlaceholder extends StatelessWidget {
  const _SectionPlaceholder({required this.section});

  final WorkspaceSection section;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;

    return Card(
      elevation: 0,
      color: colors.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: BorderSide(color: colors.outlineVariant),
      ),
      child: Padding(
        padding: const EdgeInsets.all(22),
        child: Row(
          children: [
            Icon(section.icon, color: colors.primary, size: 26),
            const SizedBox(width: 14),
            Expanded(
              child: Text(
                'Management and approval tasks are handled in Atlas Web. '
                'Only your assigned company roles can access those records.',
                style: theme.textTheme.bodyMedium?.copyWith(
                  color: colors.onSurfaceVariant,
                  height: 1.5,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _OpointPhoneVerificationCard extends StatefulWidget {
  const _OpointPhoneVerificationCard({
    required this.companyId,
    required this.repository,
  });

  final String companyId;
  final OpointSessionRepository repository;

  @override
  State<_OpointPhoneVerificationCard> createState() =>
      _OpointPhoneVerificationCardState();
}

class _OpointPhoneVerificationCardState
    extends State<_OpointPhoneVerificationCard> {
  final _phoneController = TextEditingController();
  final _codeController = TextEditingController();
  bool _loading = true;
  bool _enabled = false;
  bool _sending = false;
  bool _verifying = false;
  bool _codeRequested = false;
  String? _notice;
  String? _error;

  @override
  void initState() {
    super.initState();
    _loadCapability();
  }

  @override
  void didUpdateWidget(covariant _OpointPhoneVerificationCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.companyId != widget.companyId) {
      _codeRequested = false;
      _codeController.clear();
      _notice = null;
      _error = null;
    }
  }

  @override
  void dispose() {
    _phoneController.dispose();
    _codeController.dispose();
    super.dispose();
  }

  Future<void> _loadCapability() async {
    try {
      final enabled = await widget.repository.phoneVerificationEnabled();
      if (!mounted) return;
      setState(() {
        _enabled = enabled;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _enabled = false;
        _loading = false;
      });
    }
  }

  Future<void> _requestCode() async {
    setState(() {
      _sending = true;
      _error = null;
      _notice = null;
    });
    try {
      final status = await widget.repository.requestPhoneVerification(
        companyId: widget.companyId,
        phoneNumber: _phoneController.text,
      );
      if (!mounted) return;
      setState(() {
        _codeRequested = status != 'already_verified';
        _notice = switch (status) {
          'already_verified' =>
            'This phone number is already verified for your Atlas account.',
          'accepted' => 'Your verification message was accepted for delivery. Enter the code when it arrives.',
          _ => 'We could not confirm whether a verification message was sent. Check your phone before requesting another code.',
        };
      });
    } on OpointAuthException catch (error) {
      if (!mounted) return;
      setState(() => _error = error.message);
    } catch (_) {
      if (!mounted) return;
      setState(() => _error = 'Phone verification is temporarily unavailable.');
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _verifyCode() async {
    setState(() {
      _verifying = true;
      _error = null;
      _notice = null;
    });
    try {
      await widget.repository.verifyPhoneVerification(
        companyId: widget.companyId,
        otp: _codeController.text,
      );
      if (!mounted) return;
      setState(() {
        _codeRequested = false;
        _codeController.clear();
        _notice = 'Your Atlas phone number has been verified.';
      });
    } on OpointAuthException catch (error) {
      if (!mounted) return;
      setState(() => _error = error.message);
    } catch (_) {
      if (!mounted) return;
      setState(() => _error = 'The verification code could not be confirmed.');
    } finally {
      if (mounted) setState(() => _verifying = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading || !_enabled) return const SizedBox.shrink();
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final busy = _sending || _verifying;
    return Card(
      elevation: 0,
      color: colors.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(18),
        side: BorderSide(color: colors.outlineVariant),
      ),
      child: Padding(
        padding: const EdgeInsets.all(22),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.verified_user_outlined, color: colors.primary),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    'Phone verification',
                    style: theme.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              'For Atlas company operations only. This does not enable phone sign-in or password recovery. Codes expire after 10 minutes; only the newest code works. Never share a code with anyone.',
              style: theme.textTheme.bodySmall?.copyWith(
                color: colors.onSurfaceVariant,
                height: 1.5,
              ),
            ),
            const SizedBox(height: 16),
            TextField(
              controller: _phoneController,
              enabled: !busy && !_codeRequested,
              keyboardType: TextInputType.phone,
              decoration: const InputDecoration(
                labelText: 'Uganda mobile number',
                hintText: '+256700123456',
                prefixIcon: Icon(Icons.phone_android_outlined),
              ),
            ),
            const SizedBox(height: 12),
            if (!_codeRequested)
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  onPressed: busy ? null : _requestCode,
                  icon: _sending
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.sms_outlined),
                  label: const Text('Send verification code'),
                ),
              )
            else ...[
              TextField(
                controller: _codeController,
                enabled: !_verifying,
                maxLength: 5,
                textCapitalization: TextCapitalization.characters,
                autocorrect: false,
                decoration: const InputDecoration(
                  labelText: 'Verification code',
                  hintText: 'A1234',
                  prefixIcon: Icon(Icons.password_outlined),
                  counterText: '',
                ),
              ),
              const SizedBox(height: 12),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  onPressed: busy ? null : _verifyCode,
                  icon: _verifying
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.verified_outlined),
                  label: const Text('Verify phone number'),
                ),
              ),
              TextButton(
                onPressed: busy
                    ? null
                    : () => setState(() {
                        _codeRequested = false;
                        _codeController.clear();
                        _notice = null;
                        _error = null;
                      }),
                child: const Text('Change number or try again'),
              ),
            ],
            if (_error != null) ...[
              const SizedBox(height: 10),
              Text(
                _error!,
                style: theme.textTheme.bodySmall?.copyWith(color: colors.error),
              ),
            ],
            if (_notice != null) ...[
              const SizedBox(height: 10),
              Text(
                _notice!,
                style: theme.textTheme.bodySmall?.copyWith(
                  color: colors.primary,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
