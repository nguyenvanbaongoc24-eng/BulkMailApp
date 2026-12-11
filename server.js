const dns = require('dns');
// FIX: Máy chủ Render (Free Tier) bị lỗi định tuyến mạng IPv6 ra ngoài (gây ENETUNREACH khi gửi Mail hoặc Fetch)
// Force toàn bộ Node.js server ưu tiên dùng mạng IPv4 100% - LUÔN ĐỂ Ở DÒNG 1
dns.setDefaultResultOrder('ipv4first');

const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const axios = require('axios');
const XLSX = require('xlsx');
require('dotenv').config();

const excelService = require('./services/excelService');
const emailService = require('./services/emailService');
const seoService = require('./services/seoService');
const quotationService = require('./services/quotationService');
// const scraperService = require('./services/scraperService'); // Moved to dynamic require for Render compatibility
let scraperService = null;
try {
    scraperService = require('./services/scraperService');
} catch (e) {
    console.warn('[SERVER] ⚠ Scraper service not loaded (puppeteer missing). Automation routes will be disabled.');
}
const { adminClient: supabase, anonClient, getClient, getUserScopedClient } = require('./services/supabaseClient');
const { google } = require('googleapis');

// Removed PUPPETEER_CACHE_DIR override to allow .puppeteerrc.cjs to manage cache location (Phase 8)

const app = express();
const port = process.env.PORT || 3000;

const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.BASE_URL 
        ? `${process.env.BASE_URL}/api/auth/google/callback`
        : 'http://localhost:3000/api/auth/google/callback'
);

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));
app.use(express.static('public'));

// --- EMERGENCY DIAGNOSTICS ---
app.get('/api/diag', async (req, res) => {
    try {
        const hb = emailService.getHeartbeat();
        const { data: camps, error: cerr } = await supabase.from('campaigns').select('id,status,sent_count,error_count,success_count').order('created_at', { ascending: false }).limit(5);
        const { data: logs, error: lerr } = await supabase.from('email_logs').select('id,status,error_message,customer_id,retry_count').order('created_at', { ascending: false }).limit(10);
        
        res.json({
            nodeVersion: process.version,
            diagCommit: "6859afd",
            heartbeat: hb,
            hasServiceKey: !!process.env.SUPABASE_SERVICE_ROLE_KEY,
            hasSmtpUser: !!process.env.SMTP_USER,
            hasSmtpPass: !!process.env.SMTP_PASS,
            recentCampaigns: camps,
            campsError: cerr,
            recentLogs: logs,
            logsError: lerr,
            server_time: new Date().toISOString(),
            version: "1.1.4-STABLE",
            dnsOrder: "ipv4first"
        });
    } catch(e) { res.json({ error: e.message }); }
});

function cleanMST(mst) {
    if (!mst) return '';
    return String(mst).replace(/\s/g, '').trim();
}

app.post('/api/debug-reset-worker', async (req, res) => {
    try {
        await supabase.from('email_logs').update({ status: 'pending', error_message: 'Manual reset by AI' }).eq('status', 'processing');
        res.json({ success: true, message: 'Worker reset successful' });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/debug-campaign/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { data: campaign } = await supabase.from('campaigns').select('*').eq('id', id).single();
        const recipients = campaign.recipients?.slice(0, 3) || [];
        
        // For each recipient, check customers and certificates tables
        const debugData = [];
        for (const r of recipients) {
            const rawMST = r.MST || r.mst || r.taxCode || '';
            const mst = cleanMST(rawMST);
            const { data: custRows } = await supabase.from('customers').select('mst,company_name,pdf_url').eq('mst', mst).limit(1);
            const { data: certRows } = await supabase.from('certificates').select('mst,pdf_url').eq('mst', mst).limit(1);
            debugData.push({
                recipient: { MST: rawMST, Cleaned: mst },
                customer_in_db: custRows?.[0] || null,
                certificate_in_db: certRows?.[0] || null
            });
        }
        
        res.json({
            id: campaign.id,
            subject: campaign.subject,
            attach_cert: campaign.attach_cert,
            template_preview: (campaign.template || '').substring(0, 200),
            total_recipients: (campaign.recipients || []).length,
            debug: debugData
        });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// Ensure required directories exist for temp file processing
if (!fs.existsSync(path.join(__dirname, 'uploads'))) {
    fs.mkdirSync(path.join(__dirname, 'uploads'));
}

const upload = multer({ dest: 'uploads/' });

// Serve Supabase config to frontend
app.get('/api/config', (req, res) => {
    res.json({
        supabaseUrl: process.env.SUPABASE_URL,
        supabaseKey: process.env.SUPABASE_KEY
    });
});

// Endpoint phục vụ TEST END-TO-END luồng email (Yêu cầu Phần 4)
app.get('/api/test-email', async (req, res) => {
    try {
        const targetEmail = req.query.email;
        if (!targetEmail) return res.status(400).json({ error: 'Thiếu query ?email=...' });
        
        const result = await emailService.testEmailFlow(targetEmail);
        res.json(result);
    } catch (e) {
        res.status(500).json({ error: e.message, stack: e.stack });
    }
});


app.get('/api/debug-sender', async (req, res) => {
    try {
        const { data: senders } = await supabase.from('senders').select('*').limit(1);
        if (!senders || senders.length === 0) return res.json({ error: 'No senders found' });
        
        const sender = senders[0];
        const token = sender.smtpPassword || '';
        res.json({
            id: sender.id,
            smtpHost: sender.smtpHost,
            token_length: token.length,
            token_prefix: token.substring(0, 10) + '...',
            clientId_length: (process.env.GOOGLE_CLIENT_ID || '').length,
            clientSecret_length: (process.env.GOOGLE_CLIENT_SECRET || '').length,
            supabaseServiceKey_present: !!process.env.SUPABASE_SERVICE_ROLE_KEY
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/debug-worker', async (req, res) => {
    try {
        const { count: campCount } = await supabase.from('campaigns').select('*', { count: 'exact', head: true });
        const { count: logCount } = await supabase.from('email_logs').select('*', { count: 'exact', head: true });
        const { data: logs } = await supabase.from('email_logs').select('status');
        
        const statusCounts = {};
        if (logs) {
            logs.forEach(l => {
                statusCounts[l.status] = (statusCounts[l.status] || 0) + 1;
            });
        }
        
        const { data: recentLogs } = await supabase.from('email_logs').select('id, campaign_id, status, error_message, created_at').order('created_at', { ascending: false }).limit(5);
        
        const heartbeat = emailService.getHeartbeat();
        
        res.json({
            serviceKey_present: !!process.env.SUPABASE_SERVICE_ROLE_KEY,
            worker_last_run: heartbeat.time,
            current_task_id: heartbeat.task,
            current_step: heartbeat.step,
            last_error: heartbeat.error,
            campaigns_total: campCount || 0,
            email_logs_total: logCount || 0,
            status_breakdown: statusCounts,
            pending_logs_count: statusCounts['pending'] || 0,
            recent_logs: recentLogs
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/count-all', async (req, res) => {
    try {
        const { count: camps } = await supabase.from('campaigns').select('*', { count: 'exact', head: true });
        const { count: logs } = await supabase.from('email_logs').select('*', { count: 'exact', head: true });
        const { count: senders } = await supabase.from('senders').select('*', { count: 'exact', head: true });
        const { count: temps } = await supabase.from('templates').select('*', { count: 'exact', head: true });
        const { count: cust } = await supabase.from('customers').select('*', { count: 'exact', head: true });
        res.json({ campaigns: camps, logs, senders, templates: temps, customers: cust });
    } catch (e) { res.json({ error: e.message }); }
});

app.get('/api/net-diag', async (req, res) => {
    const results = {};
    try {
        const dns = require('dns').promises;
        const target = 'smtp.gmail.com';
        
        results.dns_v4 = await dns.resolve4(target).catch(e => e.message);
        results.dns_v6 = await dns.resolve6(target).catch(e => e.message);
        results.dns_lookup = await dns.lookup(target).catch(e => e.message);
        results.dns_lookup_v4 = await dns.lookup(target, { family: 4 }).catch(e => e.message);
        
        const net = require('net');
        const checkPort = (host, port) => new Promise(res => {
            const socket = net.createConnection(port, host);
            socket.setTimeout(3000);
            socket.on('connect', () => { socket.destroy(); res('OPEN'); });
            socket.on('error', (e) => res('CLOSED: ' + e.message));
            socket.on('timeout', () => { socket.destroy(); res('TIMEOUT'); });
        });
        
        results.port_587 = await checkPort(target, 587);
        results.port_465 = await checkPort(target, 465);
        
        res.json(results);
    } catch (e) { res.json({ error: e.message }); }
});

app.get('/api/reset-worker', async (req, res) => {
    try {
        const { count, error } = await supabase
            .from('email_logs')
            .update({ 
                status: 'pending', 
                last_retry_time: null,
                error_message: 'Manual reset via /api/reset-worker'
            })
            .eq('status', 'processing')
            .select('*', { count: 'exact', head: true });
            
        res.json({
            success: true,
            rows_affected: count || 0,
            error: error ? error.message : null
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Middleware to verify Supabase Auth Session + Fetch Role/Settings
const authenticate = async (req, res, next) => {
    let token = req.query.access_token; // Support URL-based auth for reports
    
    if (!token && req.headers.authorization) {
        token = req.headers.authorization.split(' ')[1];
    }

    if (!token) {
        console.warn('[AUTH] Missing token');
        return res.status(401).json({ error: 'Unauthorized: Missing token' });
    }

    try {
        const { data: { user }, error } = await anonClient.auth.getUser(token);
        
        if (error || !user) {
            console.error('[AUTH] getUser failed:', error?.message || 'No user found', 'Token prefix:', token.substring(0, 10));
            return res.status(401).json({ error: 'Invalid session: ' + (error?.message || 'No user found') });
        }

        // --- FETCH ROLE & SETTINGS ---
        // 1. Ensure user exists in public.users (Sync)
        let profile = null;
        try {
            const { data, error: profileErr } = await supabase
                .from('users')
                .select('role')
                .eq('id', user.id)
                .single();

            if (profileErr) {
                console.warn(`[AUTH] Profile fetch error for ${user.email}:`, profileErr.message);
            } else {
                profile = data;
            }
        } catch (err) {
            console.error(`[AUTH] Profile query exception:`, err.message);
        }

        if (!profile) {
            // Check if we can/should create the profile
            // If recursion error happened, insertion might also fail if using adminClient without serviceKey
            try {
                const { data: newProfile, error: createErr } = await supabase
                    .from('users')
                    .insert({ id: user.id, email: user.email, role: 'staff' })
                    .select('role')
                    .single();
                if (!createErr) profile = newProfile;
                else console.warn(`[AUTH] Could not auto-create profile:`, createErr.message);
            } catch (err) {
                console.error(`[AUTH] Profile creation exception:`, err.message);
            }
        }

        // 2. Fetch user settings
        let settings = null;
        try {
            const { data, error: settingsErr } = await supabase
                .from('user_settings')
                .select('*')
                .eq('user_id', user.id)
                .single();
            if (settingsErr) {
                console.warn(`[AUTH] Settings fetch error:`, settingsErr.message);
            } else {
                settings = data;
            }
        } catch (err) {
            console.error(`[AUTH] Settings query exception:`, err.message);
        }

        req.user = { 
            ...user, 
            role: profile?.role || 'staff',
            settings: settings || { theme: 'dark', default_storage_path: 'C:/Downloads/CA2_Automation' }
        };
        req.token = token;
        next();
    } catch (e) {
        console.error('[AUTH] Critical error during authentication:', e.message);
        return res.status(500).json({ error: 'Internal Auth Error: ' + e.message });
    }
};

const checkAdmin = (req, res, next) => {
    if (req.user && req.user.role === 'admin') {
        next();
    } else {
        res.status(403).json({ error: 'Quyền truy cập bị từ chối. Khu vực dành riêng cho Quản trị viên.' });
    }
};

// --- Auth Routes ---
app.post('/api/register', async (req, res) => {
    try {
        const { email, password, name } = req.body;
        
        // Fast-path: Auto-confirm & bypass limits if Service Role Key is available
        if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
            const { data: adminData, error: adminError } = await supabase.auth.admin.createUser({
                email,
                password,
                email_confirm: true,
                user_metadata: { full_name: name }
            });

            if (adminError) return res.status(400).json({ error: adminError.message });
            
            // Auto login
            const { data: loginData, error: loginError } = await anonClient.auth.signInWithPassword({ email, password });
            if (loginError) return res.status(400).json({ error: loginError.message });
            
            return res.json({ token: loginData.session.access_token, user: loginData.user });
        }

        // Standard Supabase Sign Up (subject to Rate Limits & strict email confirmations)
        const { data, error } = await anonClient.auth.signUp({
            email, password,
            options: { data: { full_name: name } }
        });

        if (error) {
            if (error.message.toLowerCase().includes('rate limit')) {
                return res.status(400).json({ error: 'Hệ thống Supabase đang giới hạn số lượng email gửi ra (Rate Limit - 3 email/giờ cho gói Free). Vui lòng thử lại sau, hoặc yêu cầu admin tắt tính năng Confirm Email.' });
            }
            return res.status(400).json({ error: error.message });
        }

        if (!data.session) {
            return res.status(200).json({ message: 'Đăng ký thành công! Vui lòng kiểm tra hộp thư (hoặc Thư rác/Spam) để xác nhận trước khi đăng nhập.' });
        }

        res.json({ token: data.session.access_token, user: data.user });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/login', async (req, res) => {
    try {
        const email = String(req.body?.email || '').trim();
        const password = String(req.body?.password || '');

        if (!email || !password) {
            return res.status(400).json({ error: 'Vui lòng nhập đầy đủ email và mật khẩu.' });
        }

        const { data, error } = await anonClient.auth.signInWithPassword({ email, password });
        if (error) {
            const msg = error.message || '';
            const isNetworkError =
                error.status === 0 ||
                error.name === 'AuthRetryableFetchError' ||
                msg.toLowerCase().includes('fetch failed') ||
                msg.toLowerCase().includes('enotfound');

            if (isNetworkError) {
                console.error('[LOGIN] Supabase connection error:', error);
                return res.status(503).json({
                    error: 'Không thể kết nối tới Supabase (project có thể đang bị tạm dừng / Paused). Vui lòng vào Supabase Dashboard để khôi phục project.'
                });
            }
            if (msg.includes('Email not confirmed')) {
                return res.status(400).json({ error: 'Vui lòng kiểm tra email và nhấp vào link xác nhận trước khi đăng nhập.' });
            }
            if (msg.toLowerCase().includes('invalid login credentials')) {
                return res.status(400).json({ error: 'Email hoặc mật khẩu không chính xác.' });
            }
            console.error('[LOGIN] Auth error:', error);
            return res.status(error.status || 400).json({ error: msg || 'Không thể đăng nhập.' });
        }
        res.json({ token: data.session.access_token, user: data.user });
    } catch (err) {
        console.error('[LOGIN] Unexpected error:', err);
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/reset-password', async (req, res) => {
    try {
        const email = String(req.body?.email || '').trim();
        if (!email) {
            return res.status(400).json({ error: 'Vui lòng nhập email để khôi phục mật khẩu.' });
        }

        const redirectTo = process.env.BASE_URL || undefined;
        const { error } = await anonClient.auth.resetPasswordForEmail(email, {
            redirectTo
        });

        if (error) {
            return res.status(400).json({ error: error.message });
        }

        return res.json({
            message: 'Nếu email tồn tại, hệ thống đã gửi hướng dẫn đặt lại mật khẩu.'
        });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

app.post('/api/reset-password/confirm', async (req, res) => {
    try {
        const accessToken = String(req.body?.access_token || '').trim();
        const password = String(req.body?.password || '');

        if (!accessToken) {
            return res.status(400).json({ error: 'Thiếu access token đặt lại mật khẩu.' });
        }

        if (!password || password.length < 6) {
            return res.status(400).json({ error: 'Mật khẩu mới phải có ít nhất 6 ký tự.' });
        }

        const recoveryClient = getUserScopedClient(accessToken);
        const { data: userData, error: userError } = await recoveryClient.auth.getUser(accessToken);
        if (userError || !userData?.user) {
            return res.status(401).json({ error: 'Link đặt lại mật khẩu không hợp lệ hoặc đã hết hạn.' });
        }

        const { data, error } = await recoveryClient.auth.updateUser({ password });
        if (error) {
            return res.status(400).json({ error: error.message });
        }

        return res.json({
            success: true,
            token: accessToken,
            user: data?.user || userData.user,
            message: 'Đặt lại mật khẩu thành công.'
        });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

app.get('/api/me', authenticate, async (req, res) => {
    // req.user is already populated by authenticate middleware
    res.json(req.user);
});

// --- Settings & User Management Routes ---

app.post('/api/settings', authenticate, async (req, res) => {
    try {
        const { theme, default_storage_path } = req.body;
        const updateData = { 
            user_id: req.user.id,
            updated_at: new Date().toISOString()
        };
        if (theme) updateData.theme = theme;
        if (default_storage_path) updateData.default_storage_path = default_storage_path;

        const { data, error } = await supabase
            .from('user_settings')
            .upsert(updateData)
            .select()
            .single();

        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/admin/users', authenticate, checkAdmin, async (req, res) => {
    try {
        const { data, error } = await supabase
            .from('users')
            .select('*')
            .order('created_at', { ascending: false });
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.patch('/api/admin/users/:id', authenticate, checkAdmin, async (req, res) => {
    try {
        const { role } = req.body;
        const { data, error } = await supabase
            .from('users')
            .update({ role })
            .eq('id', req.params.id)
            .select()
            .single();
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/admin/users/:id', authenticate, checkAdmin, async (req, res) => {
    try {
        // First delete from public.users (auth.users deletion would require admin privileges usually done via dashboard)
        const { error } = await supabase
            .from('users')
            .delete()
            .eq('id', req.params.id);
        if (error) throw error;
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Routes
app.post('/api/upload', upload.single('file'), (req, res) => {
    try {
        const filePath = req.file.path;
        const data = excelService.parseExcel(filePath);
        fs.unlinkSync(filePath); // Clean up
        res.json({ data });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// PDF Upload to Supabase Storage
app.post('/api/customers/upload-pdf', authenticate, upload.single('pdf'), async (req, res) => {
    try {
        const { taxCode } = req.body;
        if (!taxCode || !req.file) {
            return res.status(400).json({ error: 'Missing taxCode or pdf file' });
        }

        const fileExt = path.extname(req.file.originalname);
        const fileName = `${req.user.id}/${taxCode}_${Date.now()}${fileExt}`;
        const filePath = req.file.path;
        const fileBuffer = fs.readFileSync(filePath);

        // Upload to Supabase Storage
        const { data: uploadData, error: uploadError } = await supabase.storage
            .from('pdf-attachments')
            .upload(fileName, fileBuffer, {
                contentType: 'application/pdf',
                upsert: true
            });

        fs.unlinkSync(filePath); // Cleanup local temp file

        if (uploadError) throw uploadError;

        // Get Public URL
        const { data: { publicUrl } } = supabase.storage
            .from('pdf-attachments')
            .getPublicUrl(fileName);

        // Update customer record
        const { error: updateError } = await supabase
            .from('customers')
            .update({ pdf_url: publicUrl })
            .eq('taxCode', taxCode)
            .eq('user_id', req.user.id);

        if (updateError) throw updateError;

        res.json({ message: 'Upload thành công', pdfUrl: publicUrl });
    } catch (error) {
        console.error('PDF Upload Error:', error);
        res.status(500).json({ error: error.message });
    }
});

// Google OAuth2 Routes
app.get('/api/auth/google/url', authenticate, (req, res) => {
    // We pass the userId in state so we know who is connecting this account
    const state = req.user.id;
    
    const url = oauth2Client.generateAuthUrl({
        access_type: 'offline',
        prompt: 'consent select_account', // Force consent and account selection
        scope: [
            'https://www.googleapis.com/auth/gmail.send', 
            'https://www.googleapis.com/auth/userinfo.email',
            'https://www.googleapis.com/auth/userinfo.profile'
        ],
        state: state
    });
    res.json({ url });
});

app.get('/api/auth/google/callback', async (req, res) => {
    try {
        const { code, state: userId } = req.query;
        if (!code || !userId) {
            return res.status(400).send('Missing code or state (userId).');
        }

        // Create a separate client instance to avoid global state interference
        const localClient = new google.auth.OAuth2(
            process.env.GOOGLE_CLIENT_ID,
            process.env.GOOGLE_CLIENT_SECRET,
            process.env.BASE_URL 
                ? `${process.env.BASE_URL}/api/auth/google/callback`
                : 'http://localhost:3000/api/auth/google/callback'
        );

        const { tokens } = await localClient.getToken(code);
        localClient.setCredentials(tokens);

        // Fetch user info using the isolated client
        const oauth2 = google.oauth2({
            auth: localClient,
            version: 'v2'
        });
        const userInfo = await oauth2.userinfo.get();
        const email = userInfo.data.email;
        const name = userInfo.data.name || email;

        // Ensure we got a refresh token
        if (!tokens.refresh_token) {
            return res.status(400).send(`
                <h2>Kết nối thất bại</h2>
                <p>Google không trả về Refresh Token. Vui lòng vào Cài đặt tài khoản Google -> Xóa quyền của ứng dụng Automation CA2. Sau đó kết nối lại và nhớ TICK chọn vào ô "Gửi email thay bạn" (Send email on your behalf).</p>
                <script>setTimeout(() => window.close(), 10000)</script>
            `);
        }
        
        // Verify scopes if possible
        if (tokens.scope && !tokens.scope.includes('gmail.send') && !tokens.scope.includes('mail.google.com')) {
            return res.status(400).send(`
                <div style="font-family: sans-serif; padding: 20px; color: #333;">
                    <h2 style="color: red;">⚠ LỖI: Bạn chưa cấp quyền gửi thư!</h2>
                    <p>Ở màn hình đăng nhập Google, bạn đã BỎ QUA việc đánh dấu tick (☑) vào ô cho phép ứng dụng gửi email.</p>
                    <p><b>Cách khắc phục:</b></p>
                    <ol>
                        <li>Đóng cửa sổ này lại.</li>
                        <li>Bấm "Kết nối Gmail API" lại một lần nữa.</li>
                        <li>Đến bước đòi quyền, <b>HÃY TICK VÀO Ô VUÔNG CÓ CHỮ "Gửi email"</b> rồi mới bấm Tiếp tục.</li>
                    </ol>
                </div>
            `);
        }

        // Save sender inside Supabase using smtpPassword as the refresh_token placeholder
        const newSender = {
            id: Date.now().toString(),
            user_id: userId,
            senderName: name,
            senderEmail: email,
            smtpHost: 'oauth2.google', // Marker to indicate OAuth2
            smtpPort: 465,
            smtpUser: email,
            smtpPassword: tokens.refresh_token,
            created_at: new Date().toISOString()
        };

        const { error } = await supabase.from('senders').insert([newSender]);
        if (error) {
            return res.status(500).send('Lỗi khi lưu tài khoản vào CSDL: ' + error.message);
        }

        // Return a simple success page that closes itself and refreshes parent
        res.send(`
            <html><body>
            <h2>Kết nối Gmail thành công!</h2>
            <p>Tài khoản <b>${email}</b> đã được kết nối.</p>
            <p>Cửa sổ này sẽ tự đóng...</p>
            <script>
                if (window.opener) {
                    window.opener.postMessage('google_auth_success', '*');
                    window.setTimeout(() => window.close(), 2000);
                }
            </script>
            </body></html>
        `);
    } catch (error) {
        console.error('Google OAuth Callback Error:', error);
        res.status(500).send('Lỗi máy chủ nội bộ khi xác thực Google: ' + error.message);
    }
});

// Sender Routes
app.get('/api/senders', authenticate, async (req, res) => {
    const { data, error } = await getClient(req.token)
        .from('senders')
        .select('*')
        .eq('user_id', req.user.id)
        .order('created_at', { ascending: false });
    if (error) return res.status(500).json({ error: error.message });
    res.json(data);
});

app.post('/api/senders', authenticate, async (req, res) => {
    const newSender = {
        id: Date.now().toString(),
        user_id: req.user.id,
        senderName: req.body.senderName,
        senderEmail: req.body.senderEmail,
        smtpHost: req.body.smtpHost,
        smtpPort: req.body.smtpPort,
        smtpUser: req.body.smtpUser,
        smtpPassword: req.body.smtpPassword,
        created_at: new Date().toISOString()
    };
    const { data, error } = await getClient(req.token).from('senders').insert([newSender]).select();
    if (error) return res.status(500).json({ error: error.message });
    res.json(data[0]);
});

app.patch('/api/senders/:id', authenticate, async (req, res) => {
    const { id } = req.params;
    const updates = {
        senderName: req.body.senderName,
        senderEmail: req.body.senderEmail,
        smtpHost: req.body.smtpHost,
        smtpPort: req.body.smtpPort,
        smtpUser: req.body.smtpUser
    };
    if (req.body.smtpPassword !== undefined) {
        updates.smtpPassword = req.body.smtpPassword;
    }
    const { data, error } = await getClient(req.token)
        .from('senders')
        .update(updates)
        .eq('id', id)
        .eq('user_id', req.user.id)
        .select();
    
    if (error) return res.status(500).json({ error: error.message });
    if (data.length === 0) return res.status(404).json({ error: 'Sender not found or unauthorized' });
    res.json(data[0]);
});

app.delete('/api/senders/:id', authenticate, async (req, res) => {
    const { id } = req.params;
    const { error } = await getClient(req.token)
        .from('senders')
        .delete()
        .eq('id', id)
        .eq('user_id', req.user.id);
    
    if (error) return res.status(500).json({ error: error.message });
    res.json({ message: 'Sender deleted successfully' });
});

// Template Routes
app.get('/api/templates', authenticate, async (req, res) => {
    const { data, error } = await supabase
        .from('templates')
        .select('*')
        .eq('user_id', req.user.id)
        .order('created_at', { ascending: false });
    if (error) return res.status(500).json({ error: error.message });
    res.json(data);
});

app.post('/api/templates', authenticate, async (req, res) => {
    const newTemplate = {
        id: Date.now().toString(),
        user_id: req.user.id,
        name: req.body.name,
        content: req.body.content,
        created_at: new Date().toISOString()
    };
    const { data, error } = await supabase.from('templates').insert([newTemplate]).select();
    if (error) return res.status(500).json({ error: error.message });
    res.json(data[0]);
});

app.delete('/api/templates/:id', authenticate, async (req, res) => {
    const { id } = req.params;
    const { error } = await supabase
        .from('templates')
        .delete()
        .eq('id', id)
        .eq('user_id', req.user.id);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ success: true, message: 'Mẫu đã được xóa.' });
});

// --- QUOTATION ROUTES ---
app.get('/api/quotations', authenticate, async (req, res) => {
    const { data, error } = await supabase
        .from('quotations')
        .select('*')
        .eq('user_id', req.user.id)
        .order('created_at', { ascending: false });
    if (error) return res.status(500).json({ error: error.message });
    res.json(data);
});

app.post('/api/quotations', authenticate, async (req, res) => {
    try {
        const { customer_name, mst, service, duration, price, package_id, quantity, total, items } = req.body;
        
        console.log(`[API] Creating quotation for: ${customer_name} (MST: ${mst})`);
        
        // Prepare data object, including items (fallback to stringified JSON if needed, but JSONB is preferred)
        const insertData = {
            user_id: req.user.id,
            customer_name,
            mst,
            service,
            duration,
            price,
            package_id,
            quantity,
            total
        };

        // If items array is provided, add it to the insert payload
        if (items && Array.isArray(items)) {
            insertData.items = items;
        }

        const { data, error } = await supabase
            .from('quotations')
            .insert([insertData])
            .select();
        
        if (error) {
            console.error('[API] Supabase Insert Error:', error);
            throw error;
        }
        
        console.log(`[API] Quotation created successfully: ${data[0].id}`);
        res.json(data[0]);
    } catch (err) {
        console.error('[API] Create Quotation Exception:', err);
        res.status(500).json({ 
            error: err.message,
            details: err.details || 'No additional details'
        });
    }
});

app.delete('/api/quotations/:id', authenticate, async (req, res) => {
    const { error } = await supabase
        .from('quotations')
        .delete()
        .eq('id', req.params.id)
        .eq('user_id', req.user.id);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ success: true });
});

// --- PRICING SYSTEM ROUTES ---

/**
 * GET /api/pricing/active
 * Lấy bảng giá đang hoạt động, group theo category và service
 */
app.get('/api/pricing/active', authenticate, async (req, res) => {
    try {
        // 1. Get active version
        const { data: version, error: vErr } = await supabase
            .from('pricing_versions')
            .select('*')
            .eq('is_active', true)
            .maybeSingle();

        if (vErr) throw vErr;
        if (!version) {
            return res.json({ version: null, categories: [] });
        }

        // 2. Get all items for this version
        const { data: items, error: iErr } = await supabase
            .from('pricing_items')
            .select('*')
            .eq('version_id', version.id)
            .eq('is_active', true);

        if (iErr) throw iErr;

        res.json({
            version: version,
            items: items
        });
    } catch (err) {
        console.error('[PRICING] GET active error:', err);
        res.status(500).json({ error: err.message });
    }
});

/**
 * GET /api/services-config
 * Lấy danh sách services và categories để setup bảng giá
 */
app.get('/api/services-config', authenticate, async (req, res) => {
    try {
        const { data: categories, error: cErr } = await supabase
            .from('service_categories')
            .select(`
                id, name,
                pricing_services (id, name)
            `);
        
        if (cErr) throw cErr;
        res.json(categories);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * POST /api/pricing/version
 * Tạo bảng giá mới (Version mới)
 */
app.post('/api/pricing/version', authenticate, async (req, res) => {
    try {
        const { name, items } = req.body; // items: [{service_id, duration, price, description}]

        if (!items || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ error: 'Danh sách giá không được để trống' });
        }

        // When SUPABASE_SERVICE_ROLE_KEY is not set, we must pass the user's JWT so RLS policies allow writes.
        // (If the service role key exists, getClient() returns the admin client and bypasses RLS.)
        const userClient = getClient(req.token);

        // 1. Start a "transaction" via sequence of calls
        // Note: Supabase JS doesn't have true transactions across tables easily without RPC, 
        // but we can manage flags carefully.

        // Deactivate all old versions
        const { error: deactivateErr } = await userClient
            .from('pricing_versions')
            .update({ is_active: false })
            .eq('is_active', true);
        if (deactivateErr) throw deactivateErr;

        // 2. Create new version
        const { data: newVersion, error: vErr } = await userClient
            .from('pricing_versions')
            .insert({ 
                name: name || `Bảng giá ${new Date().toLocaleDateString('vi-VN')}`,
                is_active: true 
            })
            .select()
            .single();

        if (vErr) throw vErr;

        // 3. Insert items
        const itemsToInsert = items.map(item => ({
            version_id: newVersion.id,
            product_group: item.product_group,
            subject_type: item.subject_type,
            transaction_type: item.transaction_type,
            product_code: item.product_code,
            package_name: item.package_name,
            service_fee: item.service_fee || 0,
            token_fee: item.token_fee || 0,
            vat_fee: item.vat_fee || 0,
            total_price: item.total_price,
            notes: item.notes,
            is_active: item.is_active !== undefined ? item.is_active : true,
            effective_date: item.effective_date || new Date().toISOString().split('T')[0]
        }));

        const { error: iErr } = await userClient
            .from('pricing_items')
            .insert(itemsToInsert);

        if (iErr) throw iErr;

        res.json({ success: true, version: newVersion });
    } catch (err) {
        console.error('[PRICING] POST version error:', err);
        res.status(500).json({ error: err.message });
    }
});

/**
 * POST /api/pricing/analyze-image
 * Phân tích ảnh bảng giá bằng AI (Groq Vision)
 */
app.post('/api/pricing/analyze-image', authenticate, async (req, res) => {
    try {
        const { image } = req.body; // base64 image
        if (!image) return res.status(400).json({ error: 'Thiếu dữ liệu hình ảnh' });

        if (!process.env.GROQ_API_KEY) {
            return res.status(500).json({ error: 'AI Service (Groq) chưa được cấu hình' });
        }

        console.log('[AI VISION] Analyzing pricing image...');
        
        // Prepare prompt for the Vision model
        const prompt = `Bạn là một trợ lý AI chuyên nghiệp. Hãy phân tích hình ảnh bảng giá dịch vụ này và trích xuất dữ liệu thành định dạng JSON.
Yêu cầu:
1. Trích xuất chính xác các Gói dịch vụ, Thời hạn và Giá tiền.
2. Output CHỈ trả về một mảng JSON duy nhất theo cấu trúc: 
   [{"service_name": "Tên dịch vụ", "items": [{"duration": "1 năm", "price": 1000000}]}]
3. Tên dịch vụ phải khớp hoặc tương tự với các dịch vụ: CKS, Hóa đơn điện tử, BHXH, Remote Signing.
4. Giá tiền phải là số nguyên (không chứa dấu chấm/phẩy).
5. Nếu không tìm thấy dữ liệu, trả về [].`;

        const groqResponse = await axios.post('https://api.groq.com/openai/v1/chat/completions', {
            model: 'llama-3.2-11b-vision-preview',
            messages: [
                {
                    role: 'user',
                    content: [
                        { type: 'text', text: prompt },
                        { type: 'image_url', image_url: { url: image } }
                    ]
                }
            ],
            temperature: 0.1,
            max_tokens: 1024
        }, {
            headers: {
                'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
                'Content-Type': 'application/json'
            }
        });

        let content = groqResponse.data.choices[0].message.content;
        console.log('[AI VISION] raw response:', content);

        // Extract JSON block if present
        const jsonMatch = content.match(/\[[\s\S]*\]/);
        if (jsonMatch) {
            const pricingData = JSON.parse(jsonMatch[0]);
            res.json({ success: true, data: pricingData });
        } else {
            res.status(500).json({ error: 'Không thể trích xuất dữ liệu JSON từ phản hồi của AI' });
        }

    } catch (err) {
        console.error('[AI VISION] Error:', err.message);
        res.status(500).json({ error: 'Lỗi phân tích ảnh: ' + err.message });
    }
});

app.post('/api/quotations/:id/generate', authenticate, async (req, res) => {
    try {
        const { id } = req.params;
        const { data: quote, error } = await supabase
            .from('quotations')
            .select('*')
            .eq('id', id)
            .eq('user_id', req.user.id)
            .single();

        if (error || !quote) return res.status(404).json({ error: 'Quotation not found' });

        // Generate PDF
        const pdfBuffer = await quotationService.generatePdf(quote);

        // Upload to Supabase Storage
        const fileName = `quotations/${req.user.id}/${quote.customer_name.replace(/\s+/g, '_')}_${id.substring(0, 5)}.pdf`;
        const { data: uploadData, error: uploadErr } = await supabase.storage
            .from('marketing-docs')
            .upload(fileName, pdfBuffer, {
                contentType: 'application/pdf',
                upsert: true
            });

        if (uploadErr) throw uploadErr;

        const { data: { publicUrl } } = supabase.storage
            .from('marketing-docs')
            .getPublicUrl(fileName);

        // Update DB with the file URL and ensure total is synced for the PDF generator next time
        await supabase
            .from('quotations')
            .update({ 
                file_url: publicUrl,
                updated_at: new Date().toISOString()
            })
            .eq('id', id);

        res.json({ success: true, url: publicUrl });
    } catch (e) {
        console.error('[SERVER] Quotation Gen Error:', e);
        res.status(500).json({ error: e.message });
    }
});

// --- STORAGE ROUTES ---
app.get('/api/storage/files', authenticate, async (req, res) => {
    try {
        // List from marketing-docs
        const { data: marketing, error: mErr } = await supabase.storage
            .from('marketing-docs')
            .list('', { sortBy: { column: 'created_at', order: 'desc' } });

        // List from quotation-templates
        const { data: templates, error: tErr } = await supabase.storage
            .from('quotation-templates')
            .list('', { sortBy: { column: 'created_at', order: 'desc' } });

        const processList = (list, bucket) => {
            return (list || []).map(f => ({
                ...f,
                url: supabase.storage.from(bucket).getPublicUrl(f.name).data.publicUrl
            }));
        };

        res.json({
            marketing: processList(marketing, 'marketing-docs'),
            templates: processList(templates, 'quotation-templates')
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/storage/upload', authenticate, upload.single('file'), async (req, res) => {
    try {
        const { bucket } = req.body;
        if (!req.file || !bucket) return res.status(400).json({ error: 'Missing file or bucket' });

        const fileBuffer = fs.readFileSync(req.file.path);
        const fileName = req.file.originalname;

        const { data, error } = await supabase.storage
            .from(bucket)
            .upload(fileName, fileBuffer, {
                contentType: req.file.mimetype,
                upsert: true
            });

        fs.unlinkSync(req.file.path); // Cleanup

        if (error) throw error;
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.delete('/api/storage/files', authenticate, async (req, res) => {
    try {
        const { bucket, name } = req.query;
        const { error } = await supabase.storage.from(bucket).remove([name]);
        if (error) throw error;
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// CA2 CRM Internal Tool API
/**
 * Helper to normalize Vietnamese text for robust comparisons
 */
function normalizeStr(str) {
    if (!str) return '';
    return str.toString()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\u0111/g, 'd')
        .replace(/\u0110/g, 'D')
        .toLowerCase()
        .trim();
}

/**
 * Helper to calculate expiration date based on start date and duration string
 */
function calculateExpirationDate(startDate, duration, cksType = '', compensateMonths = 0) {
    if (!startDate || !duration) return null;
    try {
        const start = new Date(startDate);
        if (isNaN(start.getTime())) return null;
        
        const durStr = String(duration || '').toLowerCase();
        let resultDate = null;
        
        // Handle CKS service types with bonus months
        if (cksType) {
            const yearsMatch = durStr.match(/(\d+)/);
            const years = yearsMatch ? parseInt(yearsMatch[1]) : 1;
            
            let bonusMonths = 0;
            if (cksType === 'gia_han_thu') {
                // 1 year -> +6, 2 years -> +9, 3 years -> +12
                bonusMonths = 3 + (years * 3);
            } else {
                // cap_moi, gia_han: 1 year -> +3, 2 years -> +6, 3 years -> +9
                bonusMonths = years * 3;
            }
            
            const result = new Date(start);
            result.setFullYear(result.getFullYear() + years);
            result.setMonth(result.getMonth() + bonusMonths);
            resultDate = result;
        } else {
            // Default calculation for non-CKS services
            let daysToAdd = 0;
            let years = 0;

            // Robust check: if duration contains "số" or "so" (quantity), don't treat it as years
            if (durStr.includes('số') || durStr.includes('so')) {
                return null; // Expiration not applicable or depends on usage
            }

            // Added 'nam' (no accent) to support normalized frontend values
            const yearsMatch = durStr.match(/(\d+)\s*(năm|nam|year|y|n)/i);
            if (yearsMatch) {
                years = parseInt(yearsMatch[1]);
            } else {
                // Only parse as years if it's a small number to avoid "500" trap
                const val = parseInt(durStr);
                if (!isNaN(val) && val <= 10) {
                    years = val;
                }
            }

            if (!isNaN(years) && years > 0) {
                if (durStr.includes('gia hạn') || durStr.includes('gia han')) {
                    daysToAdd = years * 365 + (years * 90);
                } else {
                    daysToAdd = years * 365;
                }
            }

            if (daysToAdd > 0) {
                resultDate = new Date(start.getTime() + daysToAdd * 24 * 60 * 60 * 1000);
            }
        }

        if (resultDate && !isNaN(resultDate.getTime())) {
            // Apply compensation months if any
            if (compensateMonths > 0) {
                resultDate.setMonth(resultDate.getMonth() + parseInt(compensateMonths));
            }
            // Final safety check before calling toISOString to prevent server crash
            if (isNaN(resultDate.getTime())) return null;
            return resultDate.toISOString().split('T')[0];
        }
        return null;
    } catch (e) {
        console.error('[CRM] Expire calculation error:', e.message);
        return null;
    }
}

app.get('/api/ca2-crm', authenticate, async (req, res) => {
    try {
        const { data, error } = await getClient(req.token)
            .from('customers')
            .select('*')
            .eq('user_id', req.user.id)
            .order('created_at', { ascending: false });

        if (error) throw error;

        // Enhance data with calculated fields
        const enhancedData = data.map(c => {
            const now = new Date();
            const exp = c.expired_date ? new Date(c.expired_date) : null;
            let daysLeft = null;
            let status = 'active';

            if (exp) {
                daysLeft = Math.ceil((exp - now) / (1000 * 60 * 60 * 24));
                if (daysLeft < 0) status = 'expired'; // Purple
                else if (daysLeft <= 30) status = 'critical'; // Red
                else if (daysLeft <= 60) status = 'warning'; // Orange
                else status = 'active'; // Green
            }

            return { ...c, daysLeft, status };
        });

        res.json({ data: enhancedData });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/ca2-crm', authenticate, async (req, res) => {
    try {
        const { mst, company_name, email, phone, service_type, start_date, duration, cks_type, compensate_months, customer_type, package_name } = req.body;
        // Auto-calculate expiration with robust service type detection
        const svcTypeNorm = normalizeStr(service_type);
        const isCKS = svcTypeNorm.includes('cks') || svcTypeNorm.includes('chu ky so');
        const expirationDate = calculateExpirationDate(start_date, duration, isCKS ? (cks_type || '') : '', compensate_months || 0);

        const insertData = {
            mst, 
            company_name, 
            email, 
            phone, 
            service_type, 
            start_date, 
            duration,
            expired_date: expirationDate,
            compensate_months: compensate_months || 0,
            customer_type,
            package_name,
            user_id: req.user.id
        };
        
        // Include CKS type and payment_status if provided
        if (cks_type) insertData.cks_type = cks_type;
        if (req.body.payment_status) insertData.payment_status = req.body.payment_status;

        const { data, error } = await getClient(req.token).from('customers').insert(insertData).select();

        if (error) throw error;
        res.json({ success: true, data: data[0] });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.patch('/api/ca2-crm/:id', authenticate, async (req, res) => {
    try {
        const { id } = req.params;
        console.log(`[CRM] Updating record ${id}...`);
        
        // Define allowed fields to prevent schema errors if frontend sends extra data
        const allowedFields = [
            'mst', 'company_name', 'email', 'phone', 'service_type', 
            'start_date', 'duration', 'cks_type', 'compensate_months', 
            'customer_type', 'package_name', 'payment_status', 'notes'
        ];
        
        const updates = {};
        allowedFields.forEach(field => {
            if (req.body[field] !== undefined) {
                updates[field] = req.body[field];
            }
        });

        if (updates.start_date || updates.duration || updates.cks_type || updates.compensate_months !== undefined || updates.service_type) {
            const { data: current, error: fetchErr } = await getClient(req.token).from('customers').select('*').eq('id', id).eq('user_id', req.user.id).single();
            
            if (fetchErr || !current) {
                console.warn('[CRM] Record not found for date sync:', id);
            } else {
                const sDate = updates.start_date || current.start_date;
                const dur = updates.duration || current.duration;
                const svcTypeRaw = updates.service_type || current.service_type || '';
                const svcTypeNorm = normalizeStr(svcTypeRaw);
                const cksType = updates.cks_type || current.cks_type || '';
                const compensate = updates.compensate_months !== undefined ? updates.compensate_months : (current.compensate_months || 0);
                
                // Robust check for CKS service
                const isCKS = svcTypeNorm.includes('cks') || svcTypeNorm.includes('chu ky so');
                updates.expired_date = calculateExpirationDate(sDate, dur, isCKS ? cksType : '', compensate);
                console.log(`[CRM] Recalculated expiry: ${updates.expired_date} (isCKS: ${isCKS})`);
            }
        }

        const { data, error } = await getClient(req.token).from('customers')
            .update(updates)
            .eq('id', id)
            .eq('user_id', req.user.id)
            .select();

        if (error) {
            console.error('[CRM] Supabase update error:', error.message);
            throw error;
        }
        
        if (!data || data.length === 0) {
            return res.status(404).json({ error: 'Không tìm thấy khách hàng hoặc bạn không có quyền chỉnh sửa.' });
        }

        res.json({ success: true, data: data[0] });
    } catch (err) {
        console.error('[CRM] PATCH Exception:', err.message);
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/ca2-crm/bulk', authenticate, async (req, res) => {
    try {
        const { mode, data } = req.body;
        
        if (mode === 'overwrite') {
            // Delete all customers for this user (or all if shared, but here we use user_id)
            await supabase.from('customers').delete().eq('user_id', req.user.id);
        }

        // Process each row to calculate expiration if missing
        const processedData = data.map(item => {
            const startDate = item.start_date;
            const duration = item.duration;
            const existingExpiry = item.expired_date || item.NgayHetHanChuKySo;
            
            return {
                ...item,
                expired_date: existingExpiry || calculateExpirationDate(startDate, duration),
                user_id: req.user.id
            };
        });

        // Batch insert/upsert
        const { error } = await supabase.from('customers').upsert(processedData);

        if (error) throw error;
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/ca2-crm/:id', authenticate, async (req, res) => {
    try {
        const { error } = await getClient(req.token).from('customers').delete().eq('id', req.params.id).eq('user_id', req.user.id);
        if (error) throw error;
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// --- CRM PRICING CONFIG (DATABASE BACKED) ---
app.get('/api/crm/prices', async (req, res) => {
    try {
        // Try DB first
        const { data, error } = await supabase.from('service_pricing').select('*').order('service_name', { ascending: true });
        
        if (!error && data && data.length > 0) {
            return res.json(data);
        }

        // Fallback to JSON file if DB empty or error
        const filePath = path.join(__dirname, 'data', 'crm_prices.json');
        if (fs.existsSync(filePath)) {
            const fileData = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            // Convert legacy JSON to flat structure if needed, or just return as is
            return res.json(fileData);
        }
        
        res.status(404).json({ error: 'No pricing data found' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/crm/prices', authenticate, async (req, res) => {
    try {
        const items = req.body; // Expecting array of pricing objects
        if (!Array.isArray(items)) throw new Error('Data must be an array');

        // Backup existing to JSON file before sync
        const filePath = path.join(__dirname, 'data', 'crm_prices_backup.json');
        const { data: current } = await supabase.from('service_pricing').select('*');
        fs.writeFileSync(filePath, JSON.stringify(current, null, 4));

        // Perform upsert
        const { data, error } = await supabase.from('service_pricing').upsert(
            items.map(i => ({ ...i, updated_at: new Date().toISOString() })),
            { onConflict: 'id' }
        ).select();

        if (error) throw error;
        res.json({ success: true, data });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/crm/prices/:id', authenticate, async (req, res) => {
    try {
        const { error } = await supabase.from('service_pricing').delete().eq('id', req.params.id);
        if (error) throw error;
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/campaigns', authenticate, async (req, res) => {
    const { data, error } = await getClient(req.token)
        .from('campaigns')
        .select('*')
        .eq('user_id', req.user.id)
        .order('created_at', { ascending: false });
    if (error) return res.status(500).json({ error: error.message });
    res.json(data);
});



app.post('/api/campaigns', authenticate, async (req, res) => {
    const campaignId = Date.now().toString();
    const recipients = req.body.recipients || [];
    
    // Support both naming versions for backward/frontend compatibility
    const attachCertVal = req.body.attachCert !== undefined ? req.body.attachCert : (req.body.attach_cert !== undefined ? req.body.attach_cert : false);

    const newCampaign = {
        id: campaignId,
        user_id: req.user.id,
        name: req.body.name,
        subject: req.body.subject,
        sender_account_id: req.body.senderAccountId || req.body.sender_account_id,
        template: req.body.template || req.body.content,
        recipients: recipients.map(r => ({ ...r, status: 'Chờ xử lý', sentTime: null })),
        attach_cert: attachCertVal,
        status: 'Chờ gửi',
        sent_count: 0,
        success_count: 0,
        error_count: 0,
        total_recipients: recipients.length,
        created_at: new Date().toISOString()
    };

    try {
        const { data, error } = await getClient(req.token).from('campaigns').insert([newCampaign]).select();
        if (error) {
            console.error('[CAMPAIGN_DB_ERROR]', error);
            return res.status(500).json({ error: error.message });
        }

        if (!data || data.length === 0) {
            console.warn('[CAMPAIGN_SAVE_WARNING] Campaign insert succeeded but no data returned via RLS.');
        }

        // Create initial logs in email_logs table for the worker
        const logs = recipients.map(r => {
            // Helper to get value case-insensitively
            const getVal = (obj, keys) => {
                const foundKey = Object.keys(obj).find(k => keys.includes(k.toLowerCase()));
                return foundKey ? String(obj[foundKey]).trim() : '';
            };

            return {
                customer_id: getVal(r, ['mst', 'taxcode', 'mã số thuế']),
                campaign_id: campaignId,
                user_id: req.user.id,
                email: getVal(r, ['email']),
                status: 'draft',
                retry_count: 0,
                created_at: new Date().toISOString()
            };
        });

        if (logs.length > 0) {
            const { error: logsError } = await getClient(req.token).from('email_logs').insert(logs);
            if (logsError) {
                console.error('Error creating email_logs:', logsError);
            }
        }
        res.json({ success: true, id: campaignId });
    } catch (error) {
        console.error('[CAMPAIGN_CRASH]', error.message);
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/campaigns/:id/send', authenticate, async (req, res) => {
    const campaignId = req.params.id;
    try {
        const { data: campaign, error: cErr } = await getClient(req.token).from('campaigns').select('*').eq('id', campaignId).eq('user_id', req.user.id).single();
        if (cErr || !campaign) throw new Error('Không tìm thấy chiến dịch');

        console.log(`\n[CAMPAIGN SEND] ========================================`);
        console.log(`[CAMPAIGN SEND] Starting campaign: ${campaignId}`);
        console.log(`[CAMPAIGN SEND] Name: ${campaign.name}`);
        console.log(`[CAMPAIGN SEND] attach_cert: ${campaign.attach_cert} (type: ${typeof campaign.attach_cert})`);
        console.log(`[CAMPAIGN SEND] sender_account_id: ${campaign.sender_account_id}`);
        console.log(`[CAMPAIGN SEND] Recipients: ${(campaign.recipients || []).length}`);

        // Update campaign status to "Đang gửi" and reset counters
        // This triggers the emailService.js worker which picks up "pending" logs
        // Ensure logs exist in email_logs table for this campaign
        const { count } = await supabase.from('email_logs').select('*', { count: 'exact', head: true }).eq('campaign_id', campaignId);
        console.log(`[CAMPAIGN SEND] Existing email_logs count: ${count || 0}`);
        
        if (!count || count === 0) {
            console.log(`[CAMPAIGN SEND] Creating missing email_logs for campaign ${campaignId}...`);
            const recipients = campaign.recipients || [];
            if (recipients.length > 0) {
                const logs = recipients.map(r => {
                    const getVal = (obj, keys) => {
                        const foundKey = Object.keys(obj).find(k => keys.includes(k.toLowerCase()));
                        return foundKey ? String(obj[foundKey]).trim() : '';
                    };
                    return {
                        customer_id: getVal(r, ['mst', 'taxcode', 'mã số thuế']),
                        campaign_id: campaignId,
                        user_id: req.user.id,
                        email: getVal(r, ['email']),
                        status: 'pending',
                        retry_count: 0,
                        created_at: new Date().toISOString()
                    };
                });
                const { error: logsError } = await getClient(req.token).from('email_logs').insert(logs);
                if (logsError) throw new Error(`Lỗi tạo hàng đợi email: ${logsError.message}`);
                console.log(`[CAMPAIGN SEND] ✅ Created ${logs.length} email_logs`);
            }
        }

        // Reset ALL logs for this campaign to "pending" so the worker can (re)process them
        // This allows the user to FIX tags/PDFs and re-run even if some were "success"
        const { count: resetCount } = await supabase.from('email_logs')
            .update({ status: 'pending', retry_count: 0, error_message: null })
            .eq('campaign_id', campaignId)
            // .in('status', ['failed', 'processing', 'success']) // Reset EVERYTHING
            .eq('user_id', req.user.id)
            .select('*', { count: 'exact', head: true });
        
        console.log(`[CAMPAIGN SEND] Reset ${resetCount || 0} logs to pending (Force Re-run mode)`);

        await supabase.from('campaigns').update({ 
            status: 'Đang gửi', 
            // We don't reset counts to 0 yet, the worker will update them as it goes
            // OR we can reset them for a clean UI
            sent_count: 0, 
            success_count: 0, 
            error_count: 0 
        }).eq('id', campaign.id).eq('user_id', req.user.id);

        console.log(`[CAMPAIGN SEND] ✅ Campaign status set to "Đang gửi". Worker will pick up tasks.`);
        console.log(`[CAMPAIGN SEND] ========================================\n`);

        res.json({ success: true, message: 'Chiến dịch đã bắt đầu (Đã reset các lỗi cũ nếu có). Vui lòng theo dõi tiến độ.' });
    } catch (err) {
        console.error(`[CAMPAIGN SEND] ❌ Error: ${err.message}`);
        res.status(500).json({ error: err.message });
    }
});

// Email Logs Route
app.get('/api/email-logs', authenticate, async (req, res) => {
    try {
        // Try fetching with join first
        let { data, error } = await supabase
            .from('email_logs')
            .select('*, campaigns(name)')
            .eq('user_id', req.user.id)
            .order('created_at', { ascending: false })
            .limit(100);

        if (error) {
            console.error('[LOGS] Join query failed, falling back to simple select:', error.message);
            // Fallback: Fetch without join
            const fallback = await supabase
                .from('email_logs')
                .select('*')
                .eq('user_id', req.user.id)
                .order('created_at', { ascending: false })
                .limit(100);
            
            if (fallback.error) throw fallback.error;
            data = fallback.data;
        }
        
        res.json(data || []);
    } catch (error) {
        console.error('[LOGS] Critical Error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/email-logs/:id/retry', authenticate, async (req, res) => {
    try {
        const { id } = req.params;
        const { error } = await supabase
            .from('email_logs')
            .update({ status: 'pending', retry_count: 0, error_message: 'Thử lại từ giao diện...' })
            .eq('id', id);
        
        if (error) throw error;
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.delete('/api/email-logs/:id', authenticate, async (req, res) => {
    try {
        const { id } = req.params;
        const { error } = await supabase
            .from('email_logs')
            .delete()
            .eq('id', id);
        
        if (error) throw error;
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.delete('/api/campaigns/:id', authenticate, async (req, res) => {
    const { error } = await supabase
        .from('campaigns')
        .delete()
        .eq('id', req.params.id)
        .eq('user_id', req.user.id);
    if (error) return res.status(500).json({ error: 'Lỗi khi xóa chiến dịch hoặc Unauthorized.' });
    res.json({ message: 'Đã xóa chiến dịch thành công.' });
});

app.get('/api/stats', authenticate, async (req, res) => {
    const { data: campaigns, error } = await supabase
        .from('campaigns')
        .select('sent_count, success_count, error_count')
        .eq('user_id', req.user.id);
    if (error) return res.status(500).json({ error: error.message });

    const stats = campaigns.reduce((acc, c) => {
        acc.totalSent += c.sent_count || 0;
        acc.totalSuccess += c.success_count || 0;
        acc.totalError += c.error_count || 0;
        return acc;
    }, { totalSent: 0, totalSuccess: 0, totalError: 0 });
    
    res.json(stats);
});


app.post('/api/ca2-crm/import', authenticate, async (req, res) => {
    try {
        const { data: rawData, mode } = req.body;
        if (!rawData || !Array.isArray(rawData)) return res.status(400).json({ error: 'Mảng dữ liệu không hợp lệ' });

        // Helper to convert Excel formats to ISO YYYY-MM-DD
        const parseExcelDate = (val) => {
            if (!val) return null;
            if (typeof val === 'string') {
                val = val.trim();
                
                // If the value is a number string (Excel serial date like "44929")
                if (/^\d{4,5}(\.\d+)?$/.test(val)) {
                    const excelSerial = parseFloat(val);
                    const d = new Date(Math.round((excelSerial - 25569) * 86400 * 1000));
                    return isNaN(d.getTime()) ? null : d.toISOString().split('T')[0];
                }

                let parts = [];
                if (val.includes('/')) parts = val.split('/');
                else if (val.includes('-')) parts = val.split('-');
                
                if (parts.length === 3) {
                    let year, month, day;
                    
                    if (parts[0].length === 4) {
                        year = parts[0];
                        month = parts[1];
                        day = parts[2];
                    } else {
                        year = parts[2];
                        if (year.length === 2) {
                            year = parseInt(year) > 50 ? '19' + year : '20' + year;
                        }
                        month = parts[1];
                        day = parts[0];
                    }
                    
                    if (parseInt(month) > 12 && parseInt(day) <= 12) {
                        let tmp = month;
                        month = day;
                        day = tmp;
                    }
                    
                    if (!isNaN(year) && !isNaN(month) && !isNaN(day)) {
                        return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                    }
                }
            }
            try {
                const d = new Date(val);
                return isNaN(d.getTime()) ? null : d.toISOString().split('T')[0];
            } catch { return null; }
        };

        const normalizePaymentStatus = (val) => {
            if (!val) return 'unpaid';
            const s = String(val).toLowerCase().trim();
            if (s.includes('đã') || s.includes('paid') || s === 'x' || s === '1' || s === 'yes' || s === 'ok') return 'paid';
            return 'unpaid';
        };

        // Map rows (supporting both template headers and exported CA2 CRM Excel headers)
        const mappedData = [];
        rawData.forEach(row => {
            const getVal = (keys) => {
                const foundKey = Object.keys(row).find(k => keys.some(target => k.trim().toLowerCase() === target.toLowerCase()));
                return foundKey ? String(row[foundKey]).trim() : '';
            };

            const mst = getVal(['MST', 'Mã số thuế', 'Tax Code', 'mst']);
            if (!mst) return;

            const sDate = parseExcelDate(getVal(['Ngày', 'Ngày cấp', 'Ngày bắt đầu', 'Start Date', 'start_date']));
            const dur = getVal(['Thời hạn', 'Thời hạn/Số lượng', 'Gói', 'Duration', 'duration', 'package_name']);
            const expDate = parseExcelDate(getVal(['Ngày hết hạn', 'Hạn GCN', 'Hạn dùng', 'Hạn sử dụng', 'Expiry', 'Expired Date', 'Expired', 'expired_date']));

            const item = {
                user_id: req.user.id,
                mst: mst,
                company_name: getVal(['Tên DN', 'Tên công ty', 'Tên doanh nghiệp', 'Công ty', 'Khách hàng', 'TenCongTy', 'company_name']),
                email: getVal(['Email đăng ký', 'Email', 'Địa chỉ email', 'email']),
                phone: getVal(['điện thoại D', 'Số điện thoại', 'Điện thoại', 'SĐT', 'Phone', 'phone']),
                service_type: getVal(['Dịch vụ', 'Loại dịch vụ', 'Service', 'service_type']),
                package_name: dur || null,
                start_date: sDate,
                duration: dur,
                expired_date: expDate || calculateExpirationDate(sDate, dur),
                payment_status: normalizePaymentStatus(getVal(['Tình trạng thanh toán', 'Thanh toán', 'Payment', 'Trạng thái', 'Payment Status', 'payment_status'])),
                notes: getVal(['Chi cục Thuế', 'Ghi chú', 'Notes', 'notes'])
            };

            if (item.company_name) {
                mappedData.push(item);
            }
        });

        if (mappedData.length === 0) throw new Error('Không có dữ liệu hợp lệ (Thiếu MST hoặc Tên công ty)');

        if (mode === 'overwrite') {
            await supabase.from('customers').delete().eq('user_id', req.user.id);
        }

        const { error } = await supabase.from('customers').insert(mappedData);
        if (error) throw error;

        res.json({ success: true, count: mappedData.length });
    } catch (error) {
        console.error('[CRM IMPORT] Error:', error);
        res.status(500).json({ error: error.message });
    }
});


// Scrape Certificate for a customer
app.post('/api/customers/:id/scrape', authenticate, async (req, res) => {
    const { id } = req.params;
    let browser = null;
    try {
        // 1. Get customer
        const { data: customer, error: fetchError } = await supabase
            .from('customers')
            .select('*')
            .eq('id', id)
            .eq('user_id', req.user.id)
            .single();
        
        if (fetchError || !customer) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
        if (!customer.mst) return res.status(400).json({ error: 'Khách hàng không có MST' });

        console.log(`[Scraper] Starting manual scrape for MST: ${customer.mst}`);
        
        // 2. Init Browser
        if (!scraperService) return res.status(400).json({ error: 'Dịch vụ Crawler không khả dụng trên máy chủ này. Vui lòng sử dụng App Desktop để cào PDF.' });
        browser = await scraperService.initBrowser();
        
        // 3. Scrape
        const result = await getLatestCertificate(browser, customer.mst, customer.serial || '', customer);
        
        if (result && result.status === 'Matched') {
            console.log(`[Scraper] Scrape success for ${customer.taxCode}. Uploading to Supabase...`);
            
            // 4. Upload to Supabase Storage
            const fileBuffer = fs.readFileSync(result.filePath);
            const path = require('path');
            const fileName = `${req.user.id}/${customer.mst}_${Date.now()}.pdf`;
            
            const { error: uploadError } = await supabase.storage
                .from('pdf-attachments')
                .upload(fileName, fileBuffer, { contentType: 'application/pdf', upsert: true });

            if (uploadError) throw uploadError;

            // 5. Get Public URL
            const { data: { publicUrl } } = supabase.storage
                .from('pdf-attachments')
                .getPublicUrl(fileName);

            // 6. Update Customer record
            await supabase.from('customers').update({ pdf_url: publicUrl }).eq('id', id);

            // Cleanup local file
            try { 
                if (result.dirPath) fs.rmSync(result.dirPath, { recursive: true, force: true }); 
            } catch(e) {}

            res.json({ success: true, pdf_url: publicUrl });
        } else {
            res.status(404).json({ error: result?.message || 'Không tìm thấy chứng thư trên hệ thống CA' });
        }
    } catch (error) {
        console.error('[Scraper Error]:', error);
        res.status(500).json({ error: 'Lỗi khi tra cứu: ' + error.message });
    } finally {
        if (browser) await browser.close();
    }
});

// 3. Test Email Endpoint (Mục 3)
app.get('/api/senders/:id/test-connection', authenticate, async (req, res) => {
    try {
        const { id } = req.params;
        const { data: sender, error } = await supabase
            .from('senders')
            .select('*')
            .eq('id', id)
            .eq('user_id', req.user.id)
            .single();
        
        if (error || !sender) return res.status(404).json({ error: 'Sender not found' });
        if (sender.smtpHost !== 'oauth2.google') return res.json({ success: true, message: 'SMTP account (No OAuth2 verification needed)' });

        const oauth2Client = new google.auth.OAuth2(
            process.env.GOOGLE_CLIENT_ID,
            process.env.GOOGLE_CLIENT_SECRET
        );
        oauth2Client.setCredentials({ refresh_token: sender.smtpPassword });

        const { token } = await oauth2Client.getAccessToken();
        if (!token) throw new Error('Refresh token invalid');

        const oauth2 = google.oauth2({ auth: oauth2Client, version: 'v2' });
        const userInfo = await oauth2.userinfo.get();

        res.json({
            success: true,
            authorizedEmail: userInfo.data.email,
            matchesSenderEmail: userInfo.data.email === sender.senderEmail,
            scopes: oauth2Client.credentials.scope
        });
    } catch (error) {
        res.status(500).json({ error: 'Connection failed: ' + error.message });
    }
});

app.post('/api/test-send-email', authenticate, async (req, res) => {
    try {
        const { senderId, testEmail, testPdfUrl, testTaxCode } = req.body;
        if (!senderId || !testEmail) return res.status(400).json({ error: 'Missing senderId or testEmail' });

        // 1. Fetch Sender
        const { data: sender, error: senderError } = await supabase
            .from('senders')
            .select('*')
            .eq('id', senderId)
            .eq('user_id', req.user.id)
            .single();
        
        if (senderError || !sender) return res.status(404).json({ error: 'Sender not found' });

        console.log(`[TestSend] 🧪 Starting test send To: ${testEmail} (PDF: ${testPdfUrl || 'No'})`);

        const isAttachMode = !!testPdfUrl;
        
        // 2. Delegate to emailService.sendGmailAPI
        const info = await emailService.sendGmailAPI({
            rawSender: sender,
            to: testEmail,
            subject: 'Test Email từ Automation CA2 - Verification',
            html: `
                <div style="font-family: sans-serif; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
                    <h2 style="color: #f97316;">Hello World!</h2>
                    <p>Đây là email thử nghiệm để kiểm tra kết nối Gmail API và Đính kèm PDF.</p>
                    <hr>
                    <p style="font-size: 12px; color: gray;">Timestamp: ${new Date().toISOString()}</p>
                </div>
            `,
            pdf_url: testPdfUrl || null,
            isAttachMode: isAttachMode
        });

        res.json({ 
            success: true, 
            message: 'Email test đã được gửi!', 
            messageId: info.messageId,
            pdfAttached: isAttachMode
        });
    } catch (error) {
        console.error('[TestSend] ❌ Error:', error);
        res.status(500).json({ error: 'Lỗi khi gửi test: ' + error.message });
    }
});

app.get('/api/crm/stats', authenticate, async (req, res) => {
    const { data: customers, error } = await supabase
        .from('customers')
        .select('expired_date')
        .eq('user_id', req.user.id);
    
    if (error) return res.status(500).json({ error: error.message });

    const now = new Date();
    const stats = { expired: 0, within30: 0, within60: 0, within90: 0, total: customers.length };

    customers.forEach(c => {
        if (!c.expired_date) return;
        const exp = new Date(c.expired_date);
        const diffDays = Math.ceil((exp - now) / (1000 * 60 * 60 * 24));

        if (diffDays < 0) stats.expired++;
        else if (diffDays <= 30) stats.within30++;
        else if (diffDays <= 60) stats.within60++;
        else if (diffDays <= 90) stats.within90++;
    });

    res.json(stats);
});

// Detailed Campaign Report Route (Phase 8 Implementation)


app.get('/api/reports/:id', authenticate, async (req, res) => {
    try {
        const { id } = req.params;
        
        // Fetch campaign details
        const { data: campaign, error: campaignError } = await supabase
            .from('campaigns')
            .select('*')
            .eq('id', id)
            .eq('user_id', req.user.id)
            .single();
        
        if (campaignError || !campaign) {
            return res.status(404).send('<h1>Chiến dịch không tồn tại hoặc bạn không có quyền xem.</h1>');
        }

        // Fetch logs for this campaign
        const { data: logs, error: logsError } = await supabase
            .from('email_logs')
            .select('*')
            .eq('campaign_id', id)
            .order('created_at', { ascending: false });

        if (logsError) throw logsError;

        // SSR HTML Template (Matching the dark/orange UI)
        const html = `
        <!DOCTYPE html>
        <html lang="vi">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Báo cáo Chiến dịch - ${campaign.name}</title>
            <script src="https://cdn.tailwindcss.com"></script>
            <style>
                @import url('https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;500;600;700;800;900&display=swap');
                body { font-family: 'Outfit', sans-serif; background: #0c0c0e; color: #fff; }
                .orange-gradient { background: linear-gradient(135deg, #f97316 0%, #ea580c 100%); }
                .glass { background: rgba(255, 255, 255, 0.03); backdrop-filter: blur(10px); border: 1px solid rgba(255, 255, 255, 0.05); }
                .custom-scrollbar::-webkit-scrollbar { width: 4px; }
                .custom-scrollbar::-webkit-scrollbar-track { background: transparent; }
                .custom-scrollbar::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.1); border-radius: 10px; }
            </style>
        </head>
        <body class="p-4 md:p-8 min-h-screen">
            <div class="max-w-7xl mx-auto space-y-6">
                <!-- Header -->
                <div class="flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div>
                        <h1 class="text-3xl font-black uppercase tracking-tighter text-white">NHẬT KÝ GỬI MAIL CHI TIẾT</h1>
                        <p class="text-gray-500 font-bold uppercase tracking-widest text-xs mt-1">CHIẾN DỊCH: ${campaign.name} (${id})</p>
                    </div>
                    <div class="flex items-center gap-2">
                        <button onclick="retryAllErrors()" id="btn-retry-all" class="bg-red-500/10 hover:bg-red-500/20 text-red-500 px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest transition-all">THỬ LẠI TẤT CẢ LỖI</button>
                        <button onclick="exportToExcel()" class="bg-white/5 hover:bg-white/10 px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest transition-all">XUẤT EXCEL</button>
                        <button onclick="window.location.reload()" class="bg-white/5 hover:bg-white/10 px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest transition-all">LÀM MỚI</button>
                        <button onclick="window.history.back()" class="orange-gradient px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest transition-all">QUAY LẠI</button>
                    </div>
                </div>

                <!-- Stats Grid -->
                <div class="grid grid-cols-2 md:grid-cols-4 gap-4">
                    <div class="glass p-5 rounded-3xl">
                        <p class="text-xs text-gray-500 font-black uppercase tracking-widest mb-1">Tổng cộng</p>
                        <p class="text-3xl font-black">${logs.length}</p>
                    </div>
                    <div class="glass p-5 rounded-3xl">
                        <p class="text-xs text-green-500 font-black uppercase tracking-widest mb-1">Thành công</p>
                        <p class="text-3xl font-black text-green-500">${logs.filter(l => l.status === 'sent').length}</p>
                    </div>
                    <div class="glass p-5 rounded-3xl">
                        <p class="text-xs text-red-500 font-black uppercase tracking-widest mb-1">Thất bại</p>
                        <p class="text-3xl font-black text-red-500">${logs.filter(l => l.status.includes('failed')).length}</p>
                    </div>
                    <div class="glass p-5 rounded-3xl">
                        <p class="text-xs text-blue-500 font-black uppercase tracking-widest mb-1">Đang chờ/Retry</p>
                        <p class="text-3xl font-black text-blue-500">${logs.filter(l => l.status === 'pending' || l.status === 'retrying').length}</p>
                    </div>
                </div>

                <!-- Log Table -->
                <div class="glass rounded-[40px] overflow-hidden border border-white/5">
                    <div class="overflow-x-auto custom-scrollbar">
                        <table class="w-full text-left border-collapse">
                            <thead>
                                <tr class="bg-black/40 border-b border-white/5">
                                    <th class="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-gray-500">THỜI GIAN</th>
                                    <th class="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-gray-500">EMAIL</th>
                                    <th class="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-gray-500">TRẠNG THÁI</th>
                                    <th class="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-gray-500">CHI TIẾT LỖI</th>
                                    <th class="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-gray-500">THAO TÁC</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${logs.map(log => `
                                    <tr class="border-b border-white/5 hover:bg-white/2 transition-all group">
                                        <td class="px-8 py-5">
                                            <p class="text-xs font-bold text-gray-300">
                                                ${new Date(log.last_retry_time || log.created_at).toLocaleString('vi-VN')}
                                            </p>
                                        </td>
                                        <td class="px-8 py-5">
                                            <p class="text-sm font-black text-white">${log.email}</p>
                                            <p class="text-[10px] text-gray-600 font-mono">MST: ${log.customer_id}</p>
                                        </td>
                                        <td class="px-8 py-5">
                                            <span class="px-3 py-1 text-[9px] font-black uppercase tracking-widest rounded-lg ${getStatusColor(log.status)}">
                                                ${log.status}
                                            </span>
                                            ${log.retry_count > 0 ? `<span class="text-[9px] text-gray-500 ml-2 font-bold">(Lần ${log.retry_count})</span>` : ''}
                                        </td>
                                        <td class="px-8 py-5">
                                            <p class="text-xs text-red-400/80 italic line-clamp-2" title="${log.retry_reason || ''}">
                                                ${log.retry_reason || '-'}
                                            </p>
                                        </td>
                                        <td class="px-8 py-5">
                                            ${(log.status.includes('failed')) ? `
                                                <button onclick="retryEmail('${log.id}')" id="btn-${log.id}" class="text-orange-500 hover:text-white border border-orange-500/30 hover:bg-orange-500 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all">
                                                    GỬI LẠI
                                                </button>
                                            ` : '-'}
                                        </td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>

            <script>
                function exportToExcel() {
                    let csv = '\uFEFFTHỜI GIAN,EMAIL,MST,TRẠNG THÁI,LỖI\n';
                    const rows = document.querySelectorAll('tbody tr');
                    rows.forEach(row => {
                        const cols = row.querySelectorAll('td');
                        if (cols.length < 4) return;
                        const time = cols[0].innerText.trim().replace(',', ' ');
                        const email = cols[1].querySelector('p').innerText.trim();
                        const mst = cols[1].querySelectorAll('p')[1].innerText.trim().replace('MST: ', '');
                        const status = cols[2].querySelector('span').innerText.trim();
                        const error = cols[3].innerText.trim().replace(',', ';');
                        csv += '"' + time + '","' + email + '","' + mst + '","' + status + '","' + error + '"\n';
                    });

                    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
                    const link = document.createElement("a");
                    link.href = URL.createObjectURL(blob);
                    link.setAttribute("download", "Bao_cao_Campaign_${id}.csv");
                    document.body.appendChild(link);
                    link.click();
                    document.body.removeChild(link);
                }

                async function retryAllErrors() {
                    const btn = document.getElementById('btn-retry-all');
                    if (!confirm('Bạn có chắc muốn gửi lại tất cả các email bị lỗi trong chiến dịch này?')) return;
                    btn.innerText = 'ĐANG XỬ LÝ...';
                    btn.disabled = true;
                    try {
                        const token = new URLSearchParams(window.location.search).get('access_token');
                        const res = await fetch('/api/campaigns/${id}/retry-all', {
                            method: 'POST',
                            headers: { 'Authorization': 'Bearer ' + token }
                        });
                        if (res.ok) {
                            alert('Đã đưa tất cả lỗi vào hàng đợi gửi lại!');
                            window.location.reload();
                        } else {
                            alert('Lỗi khi thực hiện.');
                            btn.innerText = 'THỬ LẠI TẤT CẢ LỖI';
                            btn.disabled = false;
                        }
                    } catch (e) {
                        alert('Lỗi kết nối: ' + e.message);
                        btn.innerText = 'THỬ LẠI TẤT CẢ LỖI';
                        btn.disabled = false;
                    }
                }

                async function retryEmail(logId) {
                    const btn = document.getElementById('btn-' + logId);
                    const originalText = btn.innerText;
                    btn.innerText = 'ĐANG ĐỢI...';
                    btn.disabled = true;

                    try {
                        const token = new URLSearchParams(window.location.search).get('access_token');
                        const res = await fetch('/api/email-logs/' + logId + '/retry', {
                            method: 'POST',
                            headers: { 'Authorization': 'Bearer ' + token }
                        });
                        
                        if (res.ok) {
                            btn.innerText = 'ĐÃ RESET';
                            btn.classList.replace('text-orange-500', 'text-green-500');
                        } else {
                            const err = await res.json();
                            alert('Lỗi: ' + err.error);
                            btn.innerText = originalText;
                            btn.disabled = false;
                        }
                    } catch (e) {
                        alert('Lỗi kết nối: ' + e.message);
                        btn.innerText = originalText;
                        btn.disabled = false;
                    }
                }
            </script>
        </body>
        </html>
        `;

        function getStatusColor(status) {
            switch(status) {
                case 'sent': return 'bg-green-500/10 text-green-500';
                case 'pending': return 'bg-blue-500/10 text-blue-500';
                case 'processing': return 'bg-orange-500/10 text-orange-500';
                case 'retrying': return 'bg-yellow-500/10 text-yellow-500';
                case 'failed': return 'bg-red-500/10 text-red-500';
                case 'failed_permanent': return 'bg-red-900/40 text-red-500 border border-red-500/20';
                default: return 'bg-gray-500/10 text-gray-500';
            }
        }

        res.send(html);
    } catch (error) {
        console.error('Report view error:', error);
        res.status(500).send('Lỗi máy chủ khi tạo báo cáo: ' + error.message);
    }
});

app.post('/api/email-logs/:id/retry', authenticate, async (req, res) => {
    try {
        const { id } = req.params;
        // Reset status to pending and reset retry count to allow worker to pick it up again
        const { error } = await supabase
            .from('email_logs')
            .update({ 
                status: 'pending', 
                retry_count: 0, 
                retry_reason: 'User manual retry trigger',
                last_retry_time: null 
            })
            .eq('id', id);

        if (error) throw error;
        res.json({ success: true, message: 'Task has been reset to pending.' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/campaigns/:id/retry-all', authenticate, async (req, res) => {
    try {
        const { id } = req.params;
        const { error } = await supabase
            .from('email_logs')
            .update({ 
                status: 'pending', 
                retry_count: 0, 
                retry_reason: 'User manual bulk retry',
                last_retry_time: null 
            })
            .eq('campaign_id', id)
            .ilike('status', '%failed%');

        if (error) throw error;
        
        // Also update the campaign status to "Đang gửi" if it was finished/error
        await supabase.from('campaigns').update({ status: 'Đang gửi' }).eq('id', id);

        res.json({ success: true, message: 'All failed tasks have been reset.' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});


// --- LOCAL AUTOMATION ENDPOINTS ---

app.delete('/api/campaigns/:id', authenticate, async (req, res) => {
    try {
        const { id } = req.params;
        // Delete logs first then campaign
        await supabase.from('email_logs').delete().eq('campaign_id', id);
        const { error } = await supabase.from('campaigns').delete().eq('id', id).eq('user_id', req.user.id);
        if (error) throw error;
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/campaigns/bulk-delete', authenticate, async (req, res) => {
    try {
        const { ids } = req.body;
        if (!ids || !Array.isArray(ids)) return res.status(400).json({ error: 'IDs array required' });
        
        await supabase.from('email_logs').delete().in('campaign_id', ids);
        const { error } = await supabase.from('campaigns').delete().in('id', ids).eq('user_id', req.user.id);
        if (error) throw error;
        res.json({ success: true, count: ids.length });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});
app.post('/api/automation/fetch-single', async (req, res) => {
    const { MST, Serial, TenCongTy, companyName } = req.body;
    if (!MST) return res.status(400).json({ success: false, error: 'Thiếu MST' });
    
    console.log(`[Automation] Request fetch for MST: ${MST}`);
    
    let browser = null;
    let timeoutHandle = null;

    try {
        // Global safety timeout for the entire request
        const requestTimeout = new Promise((_, reject) => {
            timeoutHandle = setTimeout(() => reject(new Error('Request Timeout (90s) - Quá thời gian xử lý')), 90000);
        });

        const task = (async () => {
            if (!scraperService) throw new Error('Dịch vụ Crawler không khả dụng trên máy chủ này (Vui lòng dùng App Desktop).');
            browser = await scraperService.initBrowser();
            const customerInfo = { 
                taxCode: MST, 
                companyName: TenCongTy || companyName || 'Company' 
            };
            return await scraperService.getLatestCertificate(browser, MST, Serial, customerInfo);
        })();

        const result = await Promise.race([task, requestTimeout]);
        clearTimeout(timeoutHandle);

        if (result && result.status === 'Matched') {
            res.json({ 
                success: true, 
                filePath: result.filePath, 
                fileName: result.fileName 
            });
        } else {
            res.status(result?.status === 'Not Found' ? 404 : 500).json({ 
                success: false, 
                error: result?.message || 'Lỗi không xác định khi tải PDF' 
            });
        }
    } catch (err) {
        console.error(`[Automation] Error fetching ${MST}:`, err.message);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle);
        if (browser) {
            try { await browser.close(); } catch(e) {}
        }
    }
});

app.post('/api/automation/sync', async (req, res) => {
    const { files } = req.body; // Array of { MST, Serial, filePath, fileName, companyName }
    console.log(`[Automation] Syncing ${files?.length} files to Supabase...`);

    if (!files || !Array.isArray(files)) {
        return res.status(400).json({ success: false, error: 'Invalid files array' });
    }

    const results = [];
    try {
        for (const file of files) {
            try {
                if (!fs.existsSync(file.filePath)) {
                    results.push({ MST: file.MST, status: 'Error', message: 'Local file missing' });
                    continue;
                }

                const fileBuffer = fs.readFileSync(file.filePath);
                const fileNameInBucket = `${file.MST}_${Date.now()}.pdf`;

                // 1. Upload to Storage (New 'pdfs' bucket)
                const { error: uploadError } = await supabase.storage
                    .from('pdfs')
                    .upload(fileNameInBucket, fileBuffer, { upsert: true, contentType: 'application/pdf' });

                if (uploadError) throw uploadError;

                const { data: { publicUrl } } = supabase.storage.from('pdfs').getPublicUrl(fileNameInBucket);

                // 2. Upsert Certificate Record (New 'certificates' table)
                const { error: upsertError } = await supabase
                    .from('certificates')
                    .upsert({
                        mst: file.MST,
                        company_name: file.TenCongTy || file.companyName,
                        pdf_url: publicUrl,
                        serial: file.Serial,
                        // user_id: req.user?.id // Uncomment if using session
                    }, { onConflict: 'mst' });

                if (upsertError) throw upsertError;

                results.push({ MST: file.MST, status: 'Synced', url: publicUrl });
                // Cleanup local file
                // try { fs.unlinkSync(file.filePath); } catch(e) {}
            } catch (err) {
                console.error(`[Automation] Sync error for ${file.MST}:`, err.message);
                results.push({ MST: file.MST, status: 'Error', message: err.message });
            }
        }
        res.json({ success: true, results });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/automation/download-tool', async (req, res) => {
    try {
        const zipFile = path.join(__dirname, 'public', 'CA2_Automation_Tool.zip');
        // Simple PowerShell command to create a zip of the root folder (Windows environment)
        // Adjust exclusions if needed
        const cmd = `powershell -Command "Compress-Archive -Path '${__dirname}\\*' -DestinationPath '${zipFile}' -Force -Exclude ('node_modules','dist','.git','.env','uploads','public\\*.zip')"`;
        
        console.log('[Download] Creating zip file...');
        require('child_process').exec(cmd, (err) => {
            if (err) {
                console.error('[Download] Zip Error:', err.message);
                return res.status(500).send('Lỗi tạo file nén: ' + err.message);
            }
            res.download(zipFile, 'CA2_Automation_Tool.zip');
        });
    } catch (err) {
        res.status(500).send('Lỗi xử lý tải về.');
    }
});

app.post('/api/automation/cleanup', (req, res) => {
    try {
        const certDir = path.join(__dirname, 'uploads', 'certs');
        if (fs.existsSync(certDir)) {
            const files = fs.readdirSync(certDir);
            for (const file of files) {
                const fullPath = path.join(certDir, file);
                if (fs.statSync(fullPath).isDirectory()) {
                    fs.rmSync(fullPath, { recursive: true, force: true });
                } else {
                    fs.unlinkSync(fullPath);
                }
            }
        }
        res.json({ success: true, message: 'Đã dọn dẹp bộ nhớ tạm local thành công.' });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Lỗi dọn dẹp: ' + err.message });
    }
});

// --- Templates API ---
app.get('/api/templates', authenticate, async (req, res) => {
    try {
        const { data, error } = await getClient(req.token)
            .from('templates')
            .select('*')
            .eq('user_id', req.user.id)
            .order('name', { ascending: true });
        if (error) throw error;
        res.json(data);
    } catch (error) { res.status(500).json({ error: error.message }); }
});

app.get('/api/templates/:id', authenticate, async (req, res) => {
    try {
        const { data, error } = await getClient(req.token)
            .from('templates')
            .select('*')
            .eq('id', req.params.id)
            .eq('user_id', req.user.id)
            .single();
        if (error) throw error;
        res.json(data);
    } catch (error) { res.status(500).json({ error: error.message }); }
});

app.post('/api/templates', authenticate, async (req, res) => {
    try {
        const { name, content } = req.body;
        console.log(`[TEMPLATE_DEBUG] User ${req.user.id} saving template: ${name}`);
        
        const { data, error } = await getClient(req.token)
            .from('templates')
            .upsert({ 
                name, 
                content, 
                user_id: req.user.id,
                updated_at: new Date().toISOString() 
            })
            .select();

        if (error) {
            console.error('[TEMPLATE_DB_ERROR]', error);
            throw error;
        }
        
        if (!data || data.length === 0) {
            console.warn('[TEMPLATE_SAVE_WARNING] Save succeeded but no data returned via RLS. Returning generic success.');
            return res.json({ success: true });
        }
        
        res.json(data[0]);
    } catch (error) { 
        console.error('[TEMPLATE_SERVER_ERROR]', error.message);
        res.status(500).json({ error: error.message }); 
    }
});

app.delete('/api/templates/:id', authenticate, async (req, res) => {
    try {
        const { error } = await supabase
            .from('templates')
            .delete()
            .eq('id', req.params.id)
            .eq('user_id', req.user.id);
        if (error) throw error;
        res.json({ message: 'Deleted' });
    } catch (error) { res.status(500).json({ error: error.message }); }
});

app.get('/api/download-tool', (req, res) => {
    const filePath = path.join(__dirname, 'public', 'CA2_Automation_Tool.zip');
    res.download(filePath, 'CA2_Automation_Tool.zip');
});

// --- SEO Content AI Routes ---

app.get('/api/seo/news', authenticate, async (req, res) => {
    try {
        const { data, error } = await supabase
            .from('tax_news')
            .select('*')
            .order('publish_date', { ascending: false })
            .limit(20);
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/seo/generate-article', authenticate, async (req, res) => {
    try {
        const { keyword, tone, length } = req.body;
        if (!keyword) return res.status(400).json({ error: 'Keyword is required' });

        const content = await seoService.generateSEOArticle(keyword, tone, length);
        
        // Return without saving (let frontend handle save) OR save directly
        const newPost = {
            user_id: req.user.id,
            title: keyword,
            content: content,
            keyword: keyword,
            status: 'draft',
            created_at: new Date().toISOString()
        };

        const { data, error } = await supabase.from('seo_posts').insert([newPost]).select();
        if (error) throw error;

        res.json(data[0]);
    } catch (err) {
        if (err.response) {
            return res.status(err.response.status).json({ error: err.response.data });
        }
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/seo/generate-image', authenticate, async (req, res) => {
    try {
        const { prompt } = req.body;
        if (!prompt) return res.status(400).json({ error: 'Prompt is required' });

        console.log('[IMAGE_GENERATION_START] Requesting image for prompt:', prompt.substring(0, 50) + '...');

        // 1. Check cache using exact prompt text
        const { data: cached, error: cacheErr } = await supabase
            .from('seo_images')
            .select('*')
            .eq('prompt', prompt)
            .limit(1);

        if (!cacheErr && cached && cached.length > 0) {
            const cachedUrl = cached[0].image_url || '';
            // If it's an old Supabase URL (which contains broken/corrupted HTML), bypass the cache
            if (!cachedUrl.includes('supabase.co')) {
                console.log('[IMAGE_GENERATION_SUCCESS] Returned cached image URL:', cachedUrl);
                return res.json(cached[0]);
            } else {
                console.log('[IMAGE_GENERATION] Cache hit but it was a broken Supabase URL. Bypassing cache to generate a fresh Pollinations URL.');
            }
        }

        // 2. Generate and upload using HuggingFace
        const imageUrl = await seoService.generateImageUrl(prompt, supabase, req.user.id);

        const newImage = {
            user_id: req.user.id,
            prompt: prompt,
            image_url: imageUrl,
            created_at: new Date().toISOString()
        };

        const { data, error } = await supabase.from('seo_images').insert([newImage]).select();
        if (error) throw error;

        console.log('[IMAGE_GENERATION_SUCCESS] Image generated and saved to DB.');
        res.json(data[0]);
    } catch (err) {
        console.error('[IMAGE_GENERATION_FAILED] Error:', err.message);
        res.status(500).json({ error: err.message });
    }
});


app.get('/api/seo/proxy-image', async (req, res) => {
    try {
        const { url } = req.query;
        if (!url) return res.status(400).send('Missing url parameter');

        console.log('[IMAGE_PROXY] Fetching URL:', url);
        const imgRes = await axios.get(url, { responseType: 'arraybuffer', timeout: 25000 });

        res.set('Content-Type', imgRes.headers['content-type'] || 'image/jpeg');
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Cache-Control', 'public, max-age=86400');
        res.send(imgRes.data);
    } catch (e) {
        console.error('[IMAGE_PROXY_ERROR]:', e.message);
        res.status(500).send(e.message);
    }
});


app.get('/api/seo/posts', authenticate, async (req, res) => {
    try {
        const { data: posts, error: error1 } = await supabase
            .from('seo_posts')
            .select('*')
            .eq('user_id', req.user.id)
            .order('created_at', { ascending: false });
        if (error1) throw error1;

        const { data: images, error: error2 } = await supabase
            .from('seo_images')
            .select('*')
            .eq('user_id', req.user.id)
            .order('created_at', { ascending: false });
        if (error2) throw error2;

        res.json({ posts, images });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/seo/posts/:id', authenticate, async (req, res) => {
    try {
        const { error } = await supabase
            .from('seo_posts')
            .delete()
            .eq('id', req.params.id)
            .eq('user_id', req.user.id);
        if (error) throw error;
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/seo/refresh-news', authenticate, async (req, res) => {
    try {
        console.log('[SEO] Manual news refresh triggered by user:', req.user.id);
        await seoService.crawlTaxNews(supabase);
        res.json({ success: true, message: 'Đã cập nhật bản tin Thuế thành công.' });
    } catch (err) {
        console.error('[SEO] Manual refresh failed:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// NOTIFICATIONS API MODULE (ADDITIVE ONLY)
// ==========================================
app.get('/api/notifications', authenticate, async (req, res) => {
    try {
        const { data, error } = await supabase
            .from('notifications')
            .select('*')
            .eq('user_id', req.user.id)
            .order('created_at', { ascending: false })
            .limit(50);

        if (error) {
            console.warn('[NOTIF] Query warning (table may not exist yet):', error.message);
            return res.json({ data: [] });
        }
        res.json({ data: data || [] });
    } catch (err) {
        console.warn('[NOTIF] Exception:', err.message);
        res.json({ data: [] });
    }
});

app.post('/api/notifications/save', authenticate, async (req, res) => {
    try {
        const { notifications } = req.body;
        if (!notifications || !Array.isArray(notifications) || notifications.length === 0) {
            return res.json({ success: true, count: 0 });
        }

        const toInsert = notifications.map(n => ({
            user_id: req.user.id,
            type: n.type || 'system',
            title: n.title,
            message: n.message || '',
            ref_id: n.ref_id ? String(n.ref_id) : null,
            is_read: !!n.is_read,
            created_at: n.created_at || new Date().toISOString()
        }));

        const { data, error } = await supabase
            .from('notifications')
            .insert(toInsert)
            .select();

        if (error) {
            console.warn('[NOTIF] Insert error (table may not exist yet):', error.message);
            return res.json({ success: false, fallback: true });
        }

        res.json({ success: true, data });
    } catch (err) {
        console.warn('[NOTIF] Save exception:', err.message);
        res.json({ success: false, fallback: true });
    }
});

app.post('/api/notifications/read', authenticate, async (req, res) => {
    try {
        const { id, ref_id } = req.body;
        let query = supabase.from('notifications').update({ is_read: true }).eq('user_id', req.user.id);
        
        if (id) {
            query = query.eq('id', id);
        } else if (ref_id) {
            query = query.eq('ref_id', String(ref_id));
        }

        const { error } = await query;
        if (error) {
            console.warn('[NOTIF] Mark read warning:', error.message);
            return res.json({ success: true, fallback: true });
        }
        res.json({ success: true });
    } catch (err) {
        console.warn('[NOTIF] Mark read exception:', err.message);
        res.json({ success: true, fallback: true });
    }
});

app.post('/api/notifications/read-all', authenticate, async (req, res) => {
    try {
        const { error } = await supabase
            .from('notifications')
            .update({ is_read: true })
            .eq('user_id', req.user.id)
            .eq('is_read', false);

        if (error) {
            console.warn('[NOTIF] Mark all read warning:', error.message);
            return res.json({ success: true, fallback: true });
        }
        res.json({ success: true });
    } catch (err) {
        console.warn('[NOTIF] Mark all read exception:', err.message);
        res.json({ success: true, fallback: true });
    }
});

// ==========================================
// CRM EXTENSIONS API MODULE (ADDITIVE ONLY)
// ==========================================

// Lấy danh sách người dùng để populate dropdown người phụ trách
app.get('/api/admin/users-list', authenticate, async (req, res) => {
    try {
        const { data, error } = await supabase.auth.admin.listUsers();
        if (error) {
            // Fallback: lấy từ bảng user settings nếu không có admin key
            const { data: settingsData } = await supabase
                .from('user_settings')
                .select('user_id, email')
                .limit(50);
            return res.json({ data: (settingsData || []).map(u => ({ id: u.user_id, email: u.email })) });
        }
        const users = (data?.users || []).map(u => ({ id: u.id, email: u.email }));
        res.json({ data: users });
    } catch (err) {
        console.warn('[CRM-EXT] users-list error:', err.message);
        res.json({ data: [] });
    }
});

// Cập nhật người phụ trách cho khách hàng (chỉ field owner_user_id)
app.patch('/api/ca2-crm/:id/owner', authenticate, async (req, res) => {
    try {
        const { id } = req.params;
        const { owner_user_id } = req.body;

        const { data, error } = await getClient(req.token)
            .from('customers')
            .update({ owner_user_id: owner_user_id || null })
            .eq('id', id)
            .eq('user_id', req.user.id)
            .select('id, owner_user_id');

        if (error) {
            console.warn('[CRM-EXT] owner update error (column may not exist yet):', error.message);
            return res.json({ success: true, fallback: true });
        }
        res.json({ success: true, data: data?.[0] });
    } catch (err) {
        console.warn('[CRM-EXT] owner PATCH exception:', err.message);
        res.json({ success: true, fallback: true });
    }
});

// Lấy lịch sử tương tác của 1 khách hàng
app.get('/api/crm/interactions/:customerId', authenticate, async (req, res) => {
    try {
        const { customerId } = req.params;
        const { data, error } = await supabase
            .from('customer_interactions')
            .select('*')
            .eq('customer_id', customerId)
            .order('created_at', { ascending: false })
            .limit(100);

        if (error) {
            console.warn('[CRM-EXT] interactions GET error (table may not exist):', error.message);
            return res.json({ data: [] });
        }
        res.json({ data: data || [] });
    } catch (err) {
        console.warn('[CRM-EXT] interactions GET exception:', err.message);
        res.json({ data: [] });
    }
});

// Thêm tương tác mới cho khách hàng
app.post('/api/crm/interactions/:customerId', authenticate, async (req, res) => {
    try {
        const { customerId } = req.params;
        const { type, content } = req.body;

        if (!content || !content.trim()) {
            return res.status(400).json({ error: 'Nội dung không được để trống' });
        }

        const validTypes = ['call', 'email', 'note', 'meeting'];
        const safeType = validTypes.includes(type) ? type : 'note';

        // Lấy email người tạo để lưu snapshot
        const createdBy = req.user.email || req.user.id || 'Unknown';

        const { data, error } = await supabase
            .from('customer_interactions')
            .insert({
                customer_id: customerId,
                user_id: req.user.id,
                type: safeType,
                content: content.trim(),
                created_by: createdBy
            })
            .select();

        if (error) {
            console.warn('[CRM-EXT] interactions POST error (table may not exist):', error.message);
            return res.json({ success: false, fallback: true });
        }
        res.json({ success: true, data: data?.[0] });
    } catch (err) {
        console.warn('[CRM-EXT] interactions POST exception:', err.message);
        res.json({ success: false, fallback: true });
    }
});

// --- Final Catch-all Global Error Handler (ENSURE JSON) ---

app.use((err, req, res, next) => {
    console.error('[GLOBAL_ERROR_HANDLER]', err);
    const status = err.status || 500;
    res.status(status).json({
        error: status === 413 ? 'Dung lượng mẫu quá lớn' : 'Lỗi hệ thống nghiêm trọng',
        message: err.message,
        path: req.path,
        suggestion: status === 413 ? 'Vui lòng giảm dung lượng hình ảnh hoặc text trong mẫu email.' : 'Vui lòng thử lại sau hoặc báo cáo kỹ thuật.'
    });
});

app.listen(port, '0.0.0.0', () => {
    console.log(`Server running at http://0.0.0.0:${port}`);
    console.log(`Automation Tool: http://localhost:${port}/automation.html`);
    // Start the background worker
    emailService.startWorker();

    // Start the SEO Crawler every 12 hours (12 * 60 * 60 * 1000 ms)
    console.log('[SEO] Khởi động bộ đếm Crawler 12h/lần...');
    seoService.crawlTaxNews(supabase); // run once on startup
    setInterval(() => {
        seoService.crawlTaxNews(supabase);
    }, 12 * 60 * 60 * 1000);
});
