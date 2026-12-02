const pool = require('../db');
const path = require('path');
const fs = require('fs');

// @desc    Obtener contenidos de un nivel (Validando rol y días de desbloqueo)
// @route   GET /api/contents/:levelId
// @access  Private
const getContentsByLevel = async (req, res) => {
    const levelId = req.params.levelId;

    try {
        // Si el usuario no es admin, verificar restricciones de acceso
        if (req.user.role !== 'admin') {
            const [userRow] = await pool.query('SELECT created_at, role FROM users WHERE id = ?', [req.user.id]);
            const [levelRow] = await pool.query('SELECT unlock_days, target_role FROM levels WHERE id = ?', [levelId]);
            
            if (levelRow.length === 0) {
                return res.status(404).json({ message: 'Nivel no encontrado' });
            }

            const level = levelRow[0];
            const user = userRow[0];

            // Validar si el nivel corresponde al rol del usuario
            if (level.target_role !== 'both' && level.target_role !== user.role) {
                return res.status(403).json({ message: 'No tienes acceso a los contenidos de este nivel.' });
            }

            // Validar días transcurridos
            const createdDate = new Date(user.created_at);
            const currentDate = new Date();
            const daysSinceCreation = Math.floor((currentDate - createdDate) / (1000 * 60 * 60 * 24));

            if (daysSinceCreation < level.unlock_days) {
                const remaining = level.unlock_days - daysSinceCreation;
                return res.status(403).json({ 
                    message: `Este nivel aún está bloqueado. Estará disponible en ${remaining} día(s).` 
                });
            }
        }

        const [contents] = await pool.query('SELECT * FROM contents WHERE level_id = ? ORDER BY id ASC', [levelId]);
        res.json(contents);
    } catch (error) {
        console.error('Error al obtener contenidos:', error);
        res.status(500).json({ message: 'Error en el servidor' });
    }
};

// @desc    Crear contenido (Subir archivo, guardar documento en BD o enlace/texto)
// @route   POST /api/contents
// @access  Private/Admin
const createContent = async (req, res) => {
    const { level_id, type, title, description } = req.body;
    const contentType = type || 'video';
    let content_url_or_text = '';

    if (req.file) {
        content_url_or_text = `/uploads/${req.file.filename}`;
    } else if (req.body.content_url_or_text) {
        content_url_or_text = req.body.content_url_or_text.trim();
    }

    if (!level_id) {
        if (req.file && fs.existsSync(req.file.path)) {
            try { fs.unlinkSync(req.file.path); } catch (e) {}
        }
        return res.status(400).json({ message: 'Debe seleccionar un nivel o módulo válido' });
    }

    if (!content_url_or_text) {
        return res.status(400).json({ message: 'Debe proveer un archivo válido, un enlace o un contenido de texto' });
    }

    const MAX_DB_FILE_BYTES = 45 * 1024 * 1024; // 45 MB límite seguro para MySQL LONGBLOB
    const shouldStoreInDb = Boolean(req.file && contentType !== 'video' && req.file.size <= MAX_DB_FILE_BYTES);

    let insertedContentId = null;

    try {
        const finalTitle = (title && title.trim()) ? title.trim() : (req.file ? req.file.originalname : 'Contenido');
        const initialUrl = shouldStoreInDb ? 'db-pending' : content_url_or_text;

        const [result] = await pool.query(
            'INSERT INTO contents (level_id, type, title, content_url_or_text, description) VALUES (?, ?, ?, ?, ?)',
            [level_id, contentType, finalTitle, initialUrl, description || '']
        );
        insertedContentId = result.insertId;

        let finalUrl = initialUrl;

        if (shouldStoreInDb) {
            const fileBuffer = fs.readFileSync(req.file.path);
            const ext = path.extname(req.file.originalname).toLowerCase();
            const docMimeMap = {
                '.pdf': 'application/pdf',
                '.doc': 'application/msword',
                '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                '.xls': 'application/vnd.ms-excel',
                '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                '.ppt': 'application/vnd.ms-powerpoint',
                '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
                '.txt': 'text/plain; charset=utf-8',
                '.csv': 'text/csv; charset=utf-8',
                '.jpg': 'image/jpeg',
                '.jpeg': 'image/jpeg',
                '.png': 'image/png',
                '.gif': 'image/gif',
                '.webp': 'image/webp'
            };
            const mimeType = docMimeMap[ext] || req.file.mimetype || 'application/octet-stream';

            await pool.query(
                'INSERT INTO content_files (content_id, filename, mime_type, file_size, data) VALUES (?, ?, ?, ?, ?)',
                [insertedContentId, req.file.originalname || req.file.filename, mimeType, req.file.size, fileBuffer]
            );

            finalUrl = `/db-file/${insertedContentId}`;
            await pool.query('UPDATE contents SET content_url_or_text = ? WHERE id = ?', [finalUrl, insertedContentId]);

            // Eliminar copia temporal del disco para no depender del almacenamiento efímero
            if (fs.existsSync(req.file.path)) {
                try { fs.unlinkSync(req.file.path); } catch (e) {}
            }
            console.log(`[Contenido] Documento guardado directamente en MySQL (Aiven): "${finalTitle}" -> ${finalUrl} (${(req.file.size / 1024).toFixed(1)} KB)`);
        } else {
            console.log(`[Contenido] Publicado con éxito: "${finalTitle}" -> ${finalUrl} (Nivel ${level_id})`);
        }

        res.status(201).json({
            id: insertedContentId,
            level_id: Number(level_id),
            type: contentType,
            title: finalTitle,
            content_url_or_text: finalUrl,
            description: description || ''
        });
    } catch (error) {
        if (insertedContentId) {
            try { await pool.query('DELETE FROM contents WHERE id = ?', [insertedContentId]); } catch (e) {}
        }
        if (req.file && fs.existsSync(req.file.path)) {
            try { fs.unlinkSync(req.file.path); } catch (e) {}
        }
        console.error('Error al crear contenido:', error);
        res.status(500).json({ message: 'Error en el servidor al guardar contenido: ' + error.message });
    }
};

// @desc    Actualizar contenido (Título/Descripción)
// @route   PUT /api/contents/:id
// @access  Private/Admin
const updateContent = async (req, res) => {
    const { title, description } = req.body;
    try {
        const [result] = await pool.query(
            'UPDATE contents SET title = ?, description = ? WHERE id = ?',
            [title, description, req.params.id]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ message: 'Contenido no encontrado' });
        }

        res.json({ message: 'Contenido actualizado correctamente' });
    } catch (error) {
        console.error('Error al actualizar contenido:', error);
        res.status(500).json({ message: 'Error en el servidor' });
    }
};

// @desc    Eliminar contenido (y eliminar archivo físico del disco si existe)
// @route   DELETE /api/contents/:id
// @access  Private/Admin
const deleteContent = async (req, res) => {
    try {
        // 1. Obtener la ruta del archivo para borrarlo del disco
        const [rows] = await pool.query('SELECT content_url_or_text FROM contents WHERE id = ?', [req.params.id]);

        if (rows.length === 0) {
            return res.status(404).json({ message: 'Contenido no encontrado' });
        }

        const fileUrl = rows[0].content_url_or_text;
        if (fileUrl && fileUrl.startsWith('/uploads/')) {
            const filename = path.basename(fileUrl);
            const physicalPath = path.join(__dirname, '../uploads', filename);
            if (fs.existsSync(physicalPath)) {
                try {
                    fs.unlinkSync(physicalPath);
                } catch (fsErr) {
                    console.error('No se pudo eliminar el archivo físico:', fsErr.message);
                }
            }
        }

        // 2. Eliminar de la base de datos
        await pool.query('DELETE FROM contents WHERE id = ?', [req.params.id]);

        res.json({ message: 'Contenido y archivos asociados eliminados correctamente' });
    } catch (error) {
        console.error('Error al eliminar contenido:', error);
        res.status(500).json({ message: 'Error en el servidor' });
    }
};

// @desc    Listar archivos existentes en /uploads que aún no están registrados en la BD
// @route   GET /api/contents/files/unlinked
// @access  Private/Admin
const getUnlinkedFiles = async (req, res) => {
    try {
        const uploadDir = path.join(__dirname, '../uploads');
        if (!fs.existsSync(uploadDir)) {
            return res.json([]);
        }

        const allFiles = fs.readdirSync(uploadDir);
        const [rows] = await pool.query('SELECT content_url_or_text FROM contents');
        const usedUrls = new Set(rows.map(r => r.content_url_or_text));

        const unlinked = allFiles
            .filter(filename =>
                filename !== '.gitkeep' &&
                !filename.endsWith('.sqlite') &&
                !usedUrls.has(`/uploads/${filename}`)
            )
            .map(filename => {
                const filePath = path.join(uploadDir, filename);
                const stat = fs.statSync(filePath);
                const ext = path.extname(filename).toLowerCase();
                const isPdf = ext === '.pdf';
                return {
                    filename,
                    url: `/uploads/${filename}`,
                    type: isPdf ? 'pdf' : 'video',
                    size: stat.size,
                    createdAt: stat.mtime
                };
            });

        res.json(unlinked);
    } catch (error) {
        console.error('Error al listar archivos en uploads:', error);
        res.status(500).json({ message: 'Error al consultar archivos en el servidor' });
    }
};

// @desc    Streaming de archivo con soporte HTTP 206 (Range requests para video y lectura de PDF)
// @route   GET /api/contents/stream/:filename
// @access  Public / Protected
const streamContentFile = (req, res) => {
    const filename = path.basename(req.params.filename);
    const filePath = path.join(__dirname, '../uploads', filename);

    if (!fs.existsSync(filePath)) {
        return res.status(404).json({ message: 'Archivo no encontrado' });
    }

    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    const range = req.headers.range;

    const ext = path.extname(filename).toLowerCase();
    const mimeTypes = {
        '.mp4': 'video/mp4',
        '.mov': 'video/mp4',
        '.m4v': 'video/mp4',
        '.mkv': 'video/x-matroska',
        '.avi': 'video/x-msvideo',
        '.webm': 'video/webm',
        '.pdf': 'application/pdf',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png'
    };
    const contentType = mimeTypes[ext] || 'application/octet-stream';

    if (range) {
        const parts = range.replace(/bytes=/, "").split("-");
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
        const chunksize = (end - start) + 1;
        const file = fs.createReadStream(filePath, { start, end });
        const head = {
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': chunksize,
            'Content-Type': contentType,
        };
        res.writeHead(206, head);
        file.pipe(res);
    } else {
        const head = {
            'Content-Length': fileSize,
            'Content-Type': contentType,
            'Accept-Ranges': 'bytes'
        };
        res.writeHead(200, head);
        fs.createReadStream(filePath).pipe(res);
    }
};

// @desc    Servir documento / PDF almacenado directamente en la base de datos MySQL
// @route   GET /api/contents/db-file/:contentId
// @access  Public / Protected
const serveDbFile = async (req, res) => {
    const contentId = Number(req.params.contentId);
    if (!contentId) {
        return res.status(400).json({ message: 'ID de contenido inválido' });
    }

    try {
        const [rows] = await pool.query(
            'SELECT filename, mime_type, file_size, data FROM content_files WHERE content_id = ? LIMIT 1',
            [contentId]
        );

        if (rows.length === 0) {
            return res.status(404).json({ message: 'Documento no encontrado en la base de datos' });
        }

        const row = rows[0];
        const buffer = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
        const totalSize = buffer.length;
        const mimeType = row.mime_type || 'application/pdf';
        const encodedName = encodeURIComponent(row.filename || `documento-${contentId}.pdf`);
        const range = req.headers.range;

        res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodedName}`);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'private, max-age=3600');

        if (range) {
            const parts = range.replace(/bytes=/, '').split('-');
            const start = parseInt(parts[0], 10);
            const end = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;
            const chunk = buffer.subarray(start, end + 1);
            res.writeHead(206, {
                'Content-Range': `bytes ${start}-${end}/${totalSize}`,
                'Content-Length': chunk.length,
                'Content-Type': mimeType
            });
            return res.end(chunk);
        }

        res.writeHead(200, {
            'Content-Length': totalSize,
            'Content-Type': mimeType
        });
        return res.end(buffer);
    } catch (error) {
        console.error('Error al servir archivo de la base de datos:', error);
        return res.status(500).json({ message: 'Error al leer el documento desde la base de datos' });
    }
};

module.exports = { 
    getContentsByLevel, 
    createContent, 
    deleteContent, 
    updateContent,
    getUnlinkedFiles,
    streamContentFile,
    serveDbFile
};
