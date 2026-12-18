import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  Edit2,
  FileSpreadsheet,
  KeyRound,
  Loader2,
  Lock,
  Phone,
  PhoneOff,
  Plus,
  Search,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import AdminBadge from '../AdminBadge';
import AdminEmptyState from '../AdminEmptyState';
import ElectionDialog from './ElectionDialog';
import {
  getKycStatusBadgeVariant,
  parseDelegatesCsv,
  toBulkImportPayloadInputs,
  type ElectionConsoleWorkspace,
} from './electionUiHelpers';
import { formatPhoneDisplay, normalizePhoneE164 } from '../../../lib/phone';
import {
  bulkImportElectionDelegates,
  deleteElectionDelegate,
  upsertElectionDelegate,
} from '../../../lib/electionAdminApi';
import {
  ELECTION_STATUS_LABELS,
  KYC_STATUS_LABELS,
  ORGANIZATION_CATEGORY_LABELS,
  type BulkImportDelegatesResponse,
  type CommitteeDelegateRow,
  type OrganizationCategory,
} from '../../../types/elections';

interface DelegatesRosterTabProps {
  workspace: ElectionConsoleWorkspace;
  isSuperAdmin: boolean;
  onRefresh: () => Promise<void>;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

type RosterFilter =
  | 'all'
  | 'club'
  | 'school_corporate'
  | 'regional_association'
  | 'standing_committee'
  | 'missing_phone';

type KycSubmissionFilter =
  | 'all'
  | 'submitted'
  | 'pending_review'
  | 'approved'
  | 'rejected'
  | 'not_started';

const CATEGORY_OPTIONS: Array<{ value: OrganizationCategory; label: string }> = [
  { value: 'club', label: ORGANIZATION_CATEGORY_LABELS.club },
  { value: 'school_corporate', label: ORGANIZATION_CATEGORY_LABELS.school_corporate },
  { value: 'regional_association', label: ORGANIZATION_CATEGORY_LABELS.regional_association },
  { value: 'standing_committee', label: ORGANIZATION_CATEGORY_LABELS.standing_committee },
];

const DelegatesRosterTab: React.FC<DelegatesRosterTabProps> = ({
  workspace,
  isSuperAdmin,
  onRefresh,
  onSuccess,
  onError,
}) => {
  const election = workspace.activeElection;
  const isPreFreeze = Boolean(
    election && (election.status === 'draft' || election.status === 'registration_open')
  );
  const canManageRoster = Boolean(isSuperAdmin && isPreFreeze);

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<RosterFilter>('all');
  const [kycFilter, setKycFilter] = useState<KycSubmissionFilter>('all');

  // Add / Edit Delegate Modal
  const [isDelegateModalOpen, setIsDelegateModalOpen] = useState(false);
  const [editingDelegate, setEditingDelegate] = useState<CommitteeDelegateRow | null>(null);
  const [orgName, setOrgName] = useState('');
  const [orgCategory, setOrgCategory] = useState<OrganizationCategory>('club');
  const [fullName, setFullName] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [delegateFormError, setDelegateFormError] = useState<string | null>(null);
  const [isSavingDelegate, setIsSavingDelegate] = useState(false);

  // Delete Delegate Confirmation
  const [deleteTarget, setDeleteTarget] = useState<CommitteeDelegateRow | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // CSV Bulk Import Modal
  const [isCsvModalOpen, setIsCsvModalOpen] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [csvError, setCsvError] = useState<string | null>(null);
  const [csvImportResult, setCsvImportResult] = useState<BulkImportDelegatesResponse | null>(null);
  const [isImportingCsv, setIsImportingCsv] = useState(false);
  const csvFileInputRef = useRef<HTMLInputElement>(null);

  const missingPhoneDelegates = useMemo(
    () => workspace.delegates.filter((d) => !d.phone_e164),
    [workspace.delegates]
  );

  const counts = useMemo(() => {
    const all = workspace.delegates.length;
    const club = workspace.delegates.filter((d) => d.organization_category === 'club').length;
    const school_corporate = workspace.delegates.filter(
      (d) => d.organization_category === 'school_corporate'
    ).length;
    const regional_association = workspace.delegates.filter(
      (d) => d.organization_category === 'regional_association'
    ).length;
    const standing_committee = workspace.delegates.filter(
      (d) => d.organization_category === 'standing_committee'
    ).length;
    const missing_phone = missingPhoneDelegates.length;
    return {
      all,
      club,
      school_corporate,
      regional_association,
      standing_committee,
      missing_phone,
    };
  }, [workspace.delegates, missingPhoneDelegates]);

  const statusCounts = useMemo(() => {
    const all = workspace.delegates.length;
    const submitted = workspace.delegates.filter((d) => d.kyc_status !== 'not_started').length;
    const pending_review = workspace.delegates.filter(
      (d) => d.kyc_status === 'submitted' || d.kyc_status === 'partially_approved'
    ).length;
    const approved = workspace.delegates.filter((d) => d.kyc_status === 'approved').length;
    const rejected = workspace.delegates.filter((d) => d.kyc_status === 'rejected').length;
    const not_started = workspace.delegates.filter((d) => d.kyc_status === 'not_started').length;
    return { all, submitted, pending_review, approved, rejected, not_started };
  }, [workspace.delegates]);

  const filteredDelegates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return workspace.delegates.filter((d) => {
      if (categoryFilter === 'missing_phone' && d.phone_e164) return false;
      if (
        categoryFilter !== 'all' &&
        categoryFilter !== 'missing_phone' &&
        d.organization_category !== categoryFilter
      ) {
        return false;
      }
      if (kycFilter === 'submitted' && d.kyc_status === 'not_started') return false;
      if (
        kycFilter === 'pending_review' &&
        d.kyc_status !== 'submitted' &&
        d.kyc_status !== 'partially_approved'
      ) {
        return false;
      }
      if (kycFilter === 'approved' && d.kyc_status !== 'approved') return false;
      if (kycFilter === 'rejected' && d.kyc_status !== 'rejected') return false;
      if (kycFilter === 'not_started' && d.kyc_status !== 'not_started') return false;
      if (!q) return true;
      return (
        d.organization_name.toLowerCase().includes(q) ||
        d.full_name.toLowerCase().includes(q) ||
        (d.phone_e164 ?? '').toLowerCase().includes(q) ||
        formatPhoneDisplay(d.phone_e164).toLowerCase().includes(q)
      );
    });
  }, [workspace.delegates, categoryFilter, kycFilter, searchQuery]);

  const existingOrgNamesLower = useMemo(
    () => new Set(workspace.delegates.map((d) => d.organization_name.trim().toLowerCase())),
    [workspace.delegates]
  );
  const existingPhones = useMemo(
    () => new Set(workspace.delegates.map((d) => d.phone_e164).filter((p): p is string => Boolean(p))),
    [workspace.delegates]
  );

  const parsedCsv = useMemo(
    () => parseDelegatesCsv(csvText, existingOrgNamesLower, existingPhones),
    [csvText, existingOrgNamesLower, existingPhones]
  );

  const validCsvRows = useMemo(
    () => parsedCsv.rows.filter((r) => r.errors.length === 0),
    [parsedCsv.rows]
  );
  const invalidCsvRows = useMemo(
    () => parsedCsv.rows.filter((r) => r.errors.length > 0),
    [parsedCsv.rows]
  );

  if (!election) return null;

  const openAddDelegateModal = () => {
    setEditingDelegate(null);
    setOrgName('');
    setOrgCategory('club');
    setFullName('');
    setPhoneInput('');
    setDelegateFormError(null);
    setIsDelegateModalOpen(true);
  };

  const openEditDelegateModal = (delegate: CommitteeDelegateRow) => {
    setEditingDelegate(delegate);
    setOrgName(delegate.organization_name);
    setOrgCategory(delegate.organization_category);
    setFullName(delegate.full_name);
    setPhoneInput(delegate.phone_e164 ? formatPhoneDisplay(delegate.phone_e164) : '');
    setDelegateFormError(null);
    setIsDelegateModalOpen(true);
  };

  const normalizedPhonePreview = phoneInput.trim() ? normalizePhoneE164(phoneInput) : null;
  const hasInvalidPhoneInput = Boolean(phoneInput.trim() && !normalizedPhonePreview);

  const handleSaveDelegate = async (e: React.FormEvent) => {
    e.preventDefault();
    setDelegateFormError(null);

    const trimmedOrg = orgName.trim();
    const trimmedName = fullName.trim();
    const trimmedPhone = phoneInput.trim();

    if (trimmedOrg.length < 2) {
      setDelegateFormError('Organization name must be at least 2 characters.');
      return;
    }
    if (trimmedName.length < 2) {
      setDelegateFormError('Representative full name must be at least 2 characters.');
      return;
    }

    let normalizedPhone: string | null = null;
    if (trimmedPhone) {
      normalizedPhone = normalizePhoneE164(trimmedPhone);
      if (!normalizedPhone) {
        setDelegateFormError(
          'Please enter a valid Sierra Leone number (e.g. 076 100 246) or international E.164 phone (+232...).'
        );
        return;
      }
    }

    setIsSavingDelegate(true);
    try {
      await upsertElectionDelegate({
        electionId: election.id,
        delegateId: editingDelegate?.id,
        organizationName: trimmedOrg,
        organizationCategory: orgCategory,
        fullName: trimmedName,
        phone: normalizedPhone,
      });
      setIsDelegateModalOpen(false);
      onSuccess(
        editingDelegate
          ? `Updated delegate record for ${trimmedOrg}.`
          : `Added delegate ${trimmedName} (${trimmedOrg}).`
      );
      await onRefresh();
    } catch (err) {
      setDelegateFormError(
        err instanceof Error ? err.message : 'Unable to save delegate record.'
      );
    } finally {
      setIsSavingDelegate(false);
    }
  };

  const handleConfirmDeleteDelegate = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeletingId(target.id);
    try {
      await deleteElectionDelegate({ electionId: election.id, delegateId: target.id });
      setDeleteTarget(null);
      onSuccess(`Deleted delegate ${target.full_name} (${target.organization_name}).`);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to delete delegate.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleCsvFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setCsvText(typeof reader.result === 'string' ? reader.result : '');
      setCsvImportResult(null);
      setCsvError(null);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleDownloadSampleCsv = () => {
    const sample = [
      'organization_name,organization_category,full_name,phone',
      '"Example Swimming Club",club,"Aminata Sesay","+232 76 123 456"',
      '"Example Secondary School",school_corporate,"Ibrahim Conteh","078 555 221"',
      '"Northern Region Association",regional_association,"Mohamed Bangura",""',
      '"Technical Committee",standing_committee,"Fatmata Koroma","+232 30 987 654"',
    ].join('\r\n');
    const blob = new Blob([sample], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sla-delegates-import-template.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleSubmitBulkCsv = async () => {
    setCsvError(null);
    const payloadInputs = toBulkImportPayloadInputs(parsedCsv.rows);
    if (payloadInputs.length === 0) {
      setCsvError('No valid delegate rows ready to import.');
      return;
    }

    setIsImportingCsv(true);
    try {
      const res = await bulkImportElectionDelegates({
        electionId: election.id,
        delegates: payloadInputs,
      });
      setCsvImportResult(res);
      if (res.imported.length > 0) {
        onSuccess(
          `Imported ${res.imported.length} delegate(s)${res.skippedCount > 0 ? ` (${res.skippedCount} skipped)` : ''}.`
        );
        await onRefresh();
      }
    } catch (err) {
      setCsvError(err instanceof Error ? err.message : 'Bulk CSV import failed.');
    } finally {
      setIsImportingCsv(false);
    }
  };

  const renderCodePinStatus = (d: CommitteeDelegateRow) => {
    if (d.is_permanently_locked) {
      return <AdminBadge variant="danger" size="sm">Locked (Reset Needed)</AdminBadge>;
    }
    if (d.has_active_access_code && d.access_code_purpose === 'pin_reset') {
      return <AdminBadge variant="warning" size="sm">PIN Reset Pending</AdminBadge>;
    }
    if (d.has_pin) {
      return <AdminBadge variant="success" size="sm">PIN Active</AdminBadge>;
    }
    if (d.has_active_access_code) {
      return <AdminBadge variant="info" size="sm">Code Issued</AdminBadge>;
    }
    return <AdminBadge variant="neutral" size="sm">Unissued</AdminBadge>;
  };

  return (
    <div className="space-y-5">
      {/* Lock Indicator */}
      {!isPreFreeze && (
        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-xs font-medium text-slate-600">
          <Lock size={13} />
          <span>Voter roll locked ({ELECTION_STATUS_LABELS[election.status]})</span>
        </div>
      )}

      {/* Missing Phone Numbers Callout */}
      {missingPhoneDelegates.length > 0 && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-amber-900">
            <AlertTriangle size={15} className="text-amber-600 flex-shrink-0" />
            <span>
              <strong>{missingPhoneDelegates.length} missing phone:</strong>{' '}
              {missingPhoneDelegates.map((d) => d.organization_name).join(', ')}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setCategoryFilter('missing_phone');
              setKycFilter('all');
            }}
            className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-600 text-white hover:bg-amber-700 transition-colors flex-shrink-0 self-start sm:self-center"
          >
            View ({missingPhoneDelegates.length})
          </button>
        </div>
      )}

      {/* Filter Tabs + Search + Actions */}
      <div className="admin-card p-4 space-y-3.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: 'All', count: counts.all },
              { id: 'club', label: 'Clubs', count: counts.club },
              { id: 'school_corporate', label: 'School & Corporate', count: counts.school_corporate },
              {
                id: 'regional_association',
                label: 'Regional Associations',
                count: counts.regional_association,
              },
              {
                id: 'standing_committee',
                label: 'Standing Committees',
                count: counts.standing_committee,
              },
              { id: 'missing_phone', label: 'Missing Phone ⚠️', count: counts.missing_phone },
            ] as Array<{ id: RosterFilter; label: string; count: number }>
          ).map((tab) => {
            const active = categoryFilter === tab.id;
            const isWarningTab = tab.id === 'missing_phone' && tab.count > 0;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategoryFilter(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all border ${
                  active
                    ? isWarningTab
                      ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                      : 'bg-primary-600 text-white border-primary-600 shadow-xs'
                    : isWarningTab
                      ? 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                    active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1">
            <div className="relative flex-1">
              <Search
                size={15}
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by organization, representative name, or phone..."
                className="admin-input pl-9 pr-8 text-xs py-2"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  aria-label="Clear search"
                >
                  <X size={14} />
                </button>
              )}
            </div>

            <select
              aria-label="Filter by submission status"
              value={kycFilter}
              onChange={(e) => setKycFilter(e.target.value as KycSubmissionFilter)}
              className="admin-select text-xs py-2 sm:w-52 shrink-0"
            >
              <option value="all">All Statuses ({statusCounts.all})</option>
              <option value="submitted">Submitted ({statusCounts.submitted})</option>
              <option value="pending_review">Awaiting Review ({statusCounts.pending_review})</option>
              <option value="approved">Approved 2/2 ({statusCounts.approved})</option>
              <option value="rejected">Rejected ({statusCounts.rejected})</option>
              <option value="not_started">Not Started ({statusCounts.not_started})</option>
            </select>
          </div>

          {canManageRoster && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setCsvText('');
                  setCsvError(null);
                  setCsvImportResult(null);
                  setIsCsvModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
              >
                <FileSpreadsheet size={14} className="text-primary-600" />
                <span>CSV Bulk Import</span>
              </button>
              <button
                type="button"
                onClick={openAddDelegateModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-primary-600 text-white rounded-lg hover:bg-primary-700 transition-colors shadow-xs"
              >
                <Plus size={14} />
                <span>Add Delegate</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Delegate Table */}
      {filteredDelegates.length === 0 ? (
        <AdminEmptyState
          icon={Users}
          title="No delegates match your filter"
          description="Try clearing your search or selecting another status or category filter."
        />
      ) : (
        <div className="admin-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200/80 text-left">
              <thead className="bg-slate-50/80">
                <tr>
                  <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Organization &amp; Category
                  </th>
                  <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Representative
                  </th>
                  <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Phone Number
                  </th>
                  <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Code / PIN
                  </th>
                  <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    KYC Accreditation
                  </th>
                  <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Voted (R{election.current_round})
                  </th>
                  {canManageRoster && (
                    <th className="px-4 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Actions
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {filteredDelegates.map((delegate) => {
                  const canEditRow = canManageRoster && delegate.kyc_status === 'not_started';
                  return (
                    <tr key={delegate.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-4 py-3.5">
                        <p className="text-xs font-semibold text-slate-900">
                          {delegate.organization_name}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {ORGANIZATION_CATEGORY_LABELS[delegate.organization_category]}
                        </p>
                      </td>

                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <span className="text-xs font-medium text-slate-800">
                          {delegate.full_name}
                        </span>
                      </td>

                      <td className="px-4 py-3.5 whitespace-nowrap">
                        {delegate.phone_e164 ? (
                          <span className="inline-flex items-center gap-1.5 text-xs font-mono text-slate-700">
                            <Phone size={12} className="text-slate-400" />
                            {formatPhoneDisplay(delegate.phone_e164)}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                            <PhoneOff size={12} className="text-amber-600" />
                            Missing Phone — Required Before Code
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3.5 whitespace-nowrap">
                        {renderCodePinStatus(delegate)}
                      </td>

                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <div className="flex flex-col items-start gap-0.5">
                          <AdminBadge
                            variant={getKycStatusBadgeVariant(delegate.kyc_status)}
                            size="sm"
                          >
                            {KYC_STATUS_LABELS[delegate.kyc_status]}
                          </AdminBadge>
                          {delegate.kyc_status === 'rejected' && delegate.rejection_reason && (
                            <span
                              title={delegate.rejection_reason}
                              className="text-[10px] text-rose-600 max-w-[180px] truncate"
                            >
                              {delegate.rejection_reason}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3.5 whitespace-nowrap">
                        {delegate.has_voted_current_round ? (
                          <AdminBadge variant="success" size="sm">
                            Voted
                          </AdminBadge>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>

                      {canManageRoster && (
                        <td className="px-4 py-3.5 whitespace-nowrap text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={!canEditRow}
                              onClick={() => openEditDelegateModal(delegate)}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-semibold transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
                                !delegate.phone_e164 && canEditRow
                                  ? 'bg-amber-100 text-amber-900 hover:bg-amber-200'
                                  : 'text-slate-500 hover:text-primary-600 hover:bg-primary-50'
                              }`}
                              title={
                                canEditRow
                                  ? !delegate.phone_e164
                                    ? 'Add missing phone number'
                                    : 'Edit delegate details'
                                  : 'Locked once delegate starts KYC'
                              }
                            >
                              <Edit2 size={13} />
                              {!delegate.phone_e164 && canEditRow && <span>Add Phone</span>}
                            </button>
                            <button
                              type="button"
                              disabled={!canEditRow || deletingId === delegate.id}
                              onClick={() => setDeleteTarget(delegate)}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                              title={
                                canEditRow
                                  ? 'Delete unstarted delegate'
                                  : 'Cannot delete once KYC has started'
                              }
                              aria-label={`Delete ${delegate.organization_name}`}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Add / Edit Delegate Modal */}
      <ElectionDialog
        isOpen={isDelegateModalOpen}
        onClose={() => setIsDelegateModalOpen(false)}
        labelledBy="delegate-dialog-title"
        maxWidthClass="max-w-lg"
      >
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
          <h2 id="delegate-dialog-title" className="text-base font-bold text-slate-900 font-heading">
            {editingDelegate ? 'Edit Delegate' : 'Add Delegate'}
          </h2>
          <button
            type="button"
            onClick={() => setIsDelegateModalOpen(false)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSaveDelegate} className="p-6 space-y-4 overflow-y-auto">
          {delegateFormError && (
            <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2">
              <AlertCircle size={15} className="text-rose-600 flex-shrink-0 mt-0.5" />
              <p className="text-xs font-medium text-rose-800">{delegateFormError}</p>
            </div>
          )}

          <div>
            <label
              htmlFor="delegate-org"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Member Organization *
            </label>
            <input
              id="delegate-org"
              type="text"
              required
              minLength={2}
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              placeholder="e.g. Baw Baw Open Water Swimming Club"
              className="admin-input text-xs py-2.5"
            />
          </div>

          <div>
            <label
              htmlFor="delegate-cat"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Organization Category *
            </label>
            <select
              id="delegate-cat"
              value={orgCategory}
              onChange={(e) => setOrgCategory(e.target.value as OrganizationCategory)}
              className="admin-select text-xs py-2.5"
            >
              {CATEGORY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="delegate-name"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Authorized Representative Name *
            </label>
            <input
              id="delegate-name"
              type="text"
              required
              minLength={2}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="e.g. Chernor Sesay"
              className="admin-input text-xs py-2.5"
            />
          </div>

          <div>
            <label
              htmlFor="delegate-phone"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Mobile / WhatsApp Number (Sierra Leone +232 or International)
            </label>
            <input
              id="delegate-phone"
              type="tel"
              value={phoneInput}
              onChange={(e) => setPhoneInput(e.target.value)}
              placeholder="e.g. 076 100 246 or +232 76 100 246"
              className="admin-input text-xs py-2.5 font-mono"
            />
            {phoneInput.trim() ? (
              normalizedPhonePreview ? (
                <p className="mt-1.5 text-[11px] font-medium text-emerald-700 flex items-center gap-1">
                  <CheckCircle2 size={12} />
                  {formatPhoneDisplay(normalizedPhonePreview)}
                </p>
              ) : (
                <p className="mt-1.5 text-[11px] font-medium text-rose-600 flex items-center gap-1">
                  <AlertCircle size={12} />
                  Invalid phone number.
                </p>
              )
            ) : (
              <p className="mt-1.5 text-[11px] text-amber-700 flex items-center gap-1">
                <KeyRound size={12} />
                Phone required before generating access code.
              </p>
            )}
          </div>

          <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setIsDelegateModalOpen(false)}
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSavingDelegate || hasInvalidPhoneInput}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-primary-600 text-white rounded-lg hover:bg-primary-700 disabled:opacity-50"
            >
              {isSavingDelegate ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                <span>{editingDelegate ? 'Save Delegate' : 'Add Delegate'}</span>
              )}
            </button>
          </div>
        </form>
      </ElectionDialog>

      {/* CSV Bulk Import Modal */}
      <ElectionDialog
        isOpen={isCsvModalOpen}
        onClose={() => setIsCsvModalOpen(false)}
        labelledBy="csv-import-title"
        maxWidthClass="max-w-4xl"
      >
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
          <div>
            <h2 id="csv-import-title" className="text-base font-bold text-slate-900 font-heading">
              CSV Bulk Delegate Import
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Upload or paste CSV rows with columns: <code className="font-mono">organization_name, organization_category, full_name, phone</code>.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setIsCsvModalOpen(false)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-6 space-y-4 overflow-y-auto">
          {csvError && (
            <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2">
              <AlertCircle size={15} className="text-rose-600 flex-shrink-0 mt-0.5" />
              <p className="text-xs font-medium text-rose-800">{csvError}</p>
            </div>
          )}

          {csvImportResult && (
            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-2 text-xs text-emerald-900">
              <p className="font-bold flex items-center gap-1.5">
                <CheckCircle2 size={15} className="text-emerald-600" />
                Import Completed: {csvImportResult.imported.length} imported, {csvImportResult.skippedCount} skipped.
              </p>
              {csvImportResult.errors.length > 0 && (
                <ul className="list-disc pl-5 text-rose-700 space-y-0.5">
                  {csvImportResult.errors.map((errItem, idx) => (
                    <li key={idx}>
                      Row {errItem.row} ({errItem.organizationName}): {errItem.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <input
                ref={csvFileInputRef}
                type="file"
                accept=".csv,text/csv"
                onChange={handleCsvFileUpload}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => csvFileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-white border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-50"
              >
                <Upload size={13} />
                <span>Choose .CSV File</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadSampleCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-primary-700 bg-primary-50 border border-primary-200 rounded-lg hover:bg-primary-100/70"
              >
                <Download size={13} />
                <span>Download Sample CSV</span>
              </button>
            </div>
            {parsedCsv.rows.length > 0 && (
              <div className="flex items-center gap-2 text-xs">
                <AdminBadge variant="success" size="sm">
                  {validCsvRows.length} Ready
                </AdminBadge>
                {invalidCsvRows.length > 0 && (
                  <AdminBadge variant="danger" size="sm">
                    {invalidCsvRows.length} Invalid (Excluded)
                  </AdminBadge>
                )}
              </div>
            )}
          </div>

          <textarea
            rows={5}
            value={csvText}
            onChange={(e) => {
              setCsvText(e.target.value);
              setCsvImportResult(null);
              setCsvError(null);
            }}
            placeholder={
              'organization_name,organization_category,full_name,phone\n"Freetown Swim Club",club,"John Doe","076 123 456"'
            }
            className="admin-input text-xs font-mono"
          />

          {parsedCsv.headerError && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">
              {parsedCsv.headerError}
            </div>
          )}

          {parsedCsv.rows.length > 0 && (
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <div className="max-h-64 overflow-y-auto">
                <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                  <thead className="bg-slate-50 sticky top-0">
                    <tr>
                      <th className="px-3 py-2 text-[10px] font-bold uppercase text-slate-500">Row</th>
                      <th className="px-3 py-2 text-[10px] font-bold uppercase text-slate-500">Organization</th>
                      <th className="px-3 py-2 text-[10px] font-bold uppercase text-slate-500">Category</th>
                      <th className="px-3 py-2 text-[10px] font-bold uppercase text-slate-500">Representative</th>
                      <th className="px-3 py-2 text-[10px] font-bold uppercase text-slate-500">Normalized Phone</th>
                      <th className="px-3 py-2 text-[10px] font-bold uppercase text-slate-500">Validation</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {parsedCsv.rows.map((row) => {
                      const hasErrors = row.errors.length > 0;
                      return (
                        <tr key={row.rowNumber} className={hasErrors ? 'bg-rose-50/40' : ''}>
                          <td className="px-3 py-2 text-slate-400 font-mono">{row.rowNumber}</td>
                          <td className="px-3 py-2 font-medium text-slate-900">
                            {row.organizationName || '—'}
                          </td>
                          <td className="px-3 py-2 text-slate-600">
                            {row.organizationCategory
                              ? ORGANIZATION_CATEGORY_LABELS[row.organizationCategory]
                              : row.rawCategory || '—'}
                          </td>
                          <td className="px-3 py-2 text-slate-700">{row.fullName || '—'}</td>
                          <td className="px-3 py-2 font-mono">
                            {row.normalizedPhone ? (
                              <span className="text-emerald-700">
                                {formatPhoneDisplay(row.normalizedPhone)}
                              </span>
                            ) : row.rawPhone ? (
                              <span className="text-rose-600">{row.rawPhone}</span>
                            ) : (
                              <span className="text-amber-700">Missing</span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {hasErrors ? (
                              <span className="text-rose-700 font-medium">{row.errors[0]}</span>
                            ) : row.warnings.length > 0 ? (
                              <span className="text-amber-700">{row.warnings[0]}</span>
                            ) : (
                              <span className="text-emerald-700 font-semibold">Valid ✓</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setIsCsvModalOpen(false)}
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              Close
            </button>
            <button
              type="button"
              disabled={isImportingCsv || validCsvRows.length === 0}
              onClick={() => void handleSubmitBulkCsv()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-primary-600 text-white rounded-lg hover:bg-primary-700 disabled:opacity-50 shadow-xs"
            >
              {isImportingCsv ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>Importing...</span>
                </>
              ) : (
                <>
                  <Upload size={14} />
                  <span>Import {validCsvRows.length} Valid Delegate(s)</span>
                </>
              )}
            </button>
          </div>
        </div>
      </ElectionDialog>

      {/* Delete Delegate Confirmation Dialog */}
      <ElectionDialog
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        labelledBy="delete-delegate-title"
        maxWidthClass="max-w-md"
      >
        {deleteTarget && (
          <div className="p-6 space-y-4">
            <h2 id="delete-delegate-title" className="text-base font-bold text-slate-900 font-heading">
              Remove Delegate?
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              Permanently remove <strong>{deleteTarget.full_name}</strong> (
              <strong>{deleteTarget.organization_name}</strong>) from this election roster?
            </p>
            <div className="pt-2 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingId === deleteTarget.id}
                onClick={() => void handleConfirmDeleteDelegate()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-rose-600 text-white rounded-lg hover:bg-rose-700 disabled:opacity-50"
              >
                {deletingId === deleteTarget.id ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Trash2 size={14} />
                )}
                <span>Remove Delegate</span>
              </button>
            </div>
          </div>
        )}
      </ElectionDialog>
    </div>
  );
};

export default DelegatesRosterTab;
