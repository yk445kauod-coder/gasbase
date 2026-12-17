/**
 * Agent-first surface: everything an AI agent needs to drive melonBase.
 */

var MCP_TOOLS = [
  { name: 'mb_list_projects', desc: 'كل المشاريع' },
  { name: 'mb_create_project', desc: 'إنشاء مشروع ومفاتيحه' },
  { name: 'mb_list_tables', desc: 'جداول المشروع' },
  { name: 'mb_create_table', desc: 'إنشاء جدول بأعمدة وسياسات' },
  { name: 'mb_describe_table', desc: 'أعمدة الجدول وأنواعها' },
  { name: 'mb_alter_table', desc: 'إضافة أو حذف عمود' },
  { name: 'mb_drop_table', desc: 'حذف جدول وصفوفه' },
  { name: 'mb_sql', desc: 'تنفيذ SQL: ربط وتجميع وDDL' },
  { name: 'mb_sql_preview', desc: 'فحص أثر جملة قبل تنفيذها' },
  { name: 'mb_generate_types', desc: 'توليد واجهات TypeScript' },
  { name: 'mb_query_rows', desc: 'قراءة صفوف بفلتر وترتيب وحد' },
  { name: 'mb_insert_rows', desc: 'إدخال صف أو عدة صفوف' },
  { name: 'mb_upsert_rows', desc: 'إدراج أو دمج على مفتاح' },
  { name: 'mb_update_row', desc: 'تعديل صف' },
  { name: 'mb_update_where', desc: 'تعديل كل الصفوف المطابقة' },
  { name: 'mb_delete_row', desc: 'حذف صف' },
  { name: 'mb_delete_where', desc: 'حذف بفلتر وإرجاع المحذوف' },
  { name: 'mb_count_rows', desc: 'عدّ الصفوف أو تجميعها' },
  { name: 'mb_aggregate', desc: 'sum/avg/min/max/count' },
  { name: 'mb_search', desc: 'بحث نصي في أعمدة' },
  { name: 'mb_create_bucket', desc: 'إنشاء حاوية تخزين' },
  { name: 'mb_list_buckets', desc: 'الحاويات وأحجامها' },
  { name: 'mb_delete_bucket', desc: 'حذف حاوية وكائناتها' },
  { name: 'mb_put_object', desc: 'رفع كائن (نص أو base64)' },
  { name: 'mb_get_object', desc: 'قراءة كائن' },
  { name: 'mb_head_object', desc: 'بيانات كائن دون محتواه' },
  { name: 'mb_list_objects', desc: 'سرد بمفتاح بادئة' },
  { name: 'mb_copy_object', desc: 'نسخ كائن' },
  { name: 'mb_delete_object', desc: 'حذف كائنات' },
  { name: 'mb_presign', desc: 'رابط موقّع ينتهي بعد مدة' },
  { name: 'mb_storage_stat', desc: 'إجمالي التخزين' },
  { name: 'mb_snapshot', desc: 'لقطة الصفوف مع مؤشر' },
  { name: 'mb_watch', desc: 'انتظار تغيير في الوقت الحقيقي' },
  { name: 'mb_changes', desc: 'تدفق التغييرات فورًا' },
  { name: 'mb_upload_file', desc: 'رفع ملف (base64)' },
  { name: 'mb_list_files', desc: 'ملفات التخزين' },
  { name: 'mb_create_user', desc: 'مستخدم نهائي (بريد/كلمة مرور)' },
  { name: 'mb_list_users', desc: 'مستخدمو المشروع' },
  { name: 'mb_publish_site', desc: 'نشر صفحة HTML كموقع' },
  { name: 'mb_list_sites', desc: 'الصفحات المنشورة' },
  { name: 'mb_bootstrap', desc: 'بناء تطبيق كامل بنداء واحد' },
  { name: 'mb_send_email', desc: 'إرسال بريد من حساب المالك' },
  { name: 'mb_create_event', desc: 'موعد في التقويم مع دعوات' },
  { name: 'mb_create_doc', desc: 'مستند Google جديد' },
  { name: 'mb_sheet_append', desc: 'إضافة صفوف لجدول Google' },
  { name: 'mb_sheet_read', desc: 'قراءة جدول Google' },
  { name: 'mb_export_project', desc: 'نسخة احتياطية JSON' },
  { name: 'mb_import_project', desc: 'استعادة نسخة' },
  { name: 'mb_api_reference', desc: 'مرجع الـ API كاملًا' },
  { name: 'mb_guide', desc: 'أدلة مختصرة: sql/storage/realtime/rls' }
];

function agentManifest_(proj) {
  var base = ScriptApp.getService().getUrl();
  var env = {
    MELONBASE_URL: base,
    MELONBASE_PROJECT: proj.id,
    MELONBASE_KEY: proj.serviceKey
  };
  return {
    endpoint: base,
    project: proj.id,
    keys: { anon: proj.anonKey, service: proj.serviceKey },
    tools: MCP_TOOLS,
    mcp: {
      melonbase: {
        command: 'node',
        args: ['/absolute/path/to/melonbase-mcp/index.js'],
        env: env
      }
    },
    mcpNpx: {
      melonbase: { command: 'npx', args: ['-y', 'melonbase-mcp'], env: env }
    },
    prompt:
      'أنت تبني تطبيقًا كاملًا على melonBase (قاعدة بيانات + تخزين + مصادقة + استضافة على Google Drive).\n' +
      'المشروع: ' + proj.id + '\nالـ endpoint: ' + base + '\n\n' +
      'خطتك: (1) صمّم الجداول والأعمدة، (2) أنشئها عبر mb_create_table، (3) أدخل بيانات البداية، ' +
      '(4) ابنِ الواجهة وارفعها بـ mb_publish_site، (5) اربط الواجهة بالـ API بالمفتاح anon. ' +
      'استخدم service key فقط في أدوات الوكيل، ولا تكتبه في كود العميل أبدًا.'
  };
}

/**
 * Live self-test (not exposed through the web router). Run from the editor
 * or via the Apps Script API with the owner's token.
 */
function selfTest() {
  var out = { steps: [] };
  var proj = projectCreate_('selftest-' + Date.now());
  out.project = proj.id; out.steps.push('project');
  tableCreate_(proj.id, 'items', [{ name: 'title', type: 'text' }, { name: 'n', type: 'number' }], { read: 'public', write: 'service' });
  out.steps.push('table');
  rowsInsert_(proj.id, 'items', [{ title: 'a', n: 1 }, { title: 'b', n: 2 }], 'self');
  var q = rowsQuery_(proj.id, 'items', { limit: 10 });
  out.rows = q.total; out.steps.push('insert+query');
  rowsUpdate_(proj.id, 'items', { id: q.rows[0].id }, { n: 9 });
  out.steps.push('update');
  var site = sitePut_(proj, 'default', 'index.html', '<h1>self test</h1>');
  out.site = site.url; out.steps.push('publish');
  var dump = projectExport_(proj);
  out.exported = Object.keys(dump.tables); out.steps.push('export');
  var imp = projectImport_(proj, dump);
  out.importAdded = imp.imported.reduce(function (a, b) { return a + b.added; }, 0); out.steps.push('import');
  out.tools = agentManifest_(proj).tools.length; out.steps.push('manifest');
  projectDelete_(proj.id);
  out.cleaned = true; out.steps.push('cleanup');
  return out;
}
