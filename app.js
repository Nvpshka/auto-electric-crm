// Конфигурация
const API_URL = 'https://script.google.com/macros/s/AKfycbxQcJ81I54_TF1Ev-bn-Fz_DNbCSNDBrTtRCa98aTPm2IBVEGgWdnAzRgRsGb0eru0i/exec'; // вставьте сюда!

// Настройка локальной базы данных (IndexedDB)
const db = new Dexie('AutoElectricCRM');
db.version(1).stores({
    clients: 'id, name, phone, carNumber, carModel, comment, visitCount',
    visits: '++id, clientId, date, workDescription, cost, paymentStatus',
    pendingSync: '++id, type, data, timestamp' // для офлайн-операций
});

// Состояние приложения
let currentUser = null;
let onlineStatus = navigator.onLine;

// Элементы DOM
const clientsList = document.getElementById('clients-list');
const visitsList = document.getElementById('visits-list');
const clientSearch = document.getElementById('client-search');
const syncStatus = document.getElementById('sync-status');

// Следим за статусом соединения
window.addEventListener('online', updateOnlineStatus);
window.addEventListener('offline', updateOnlineStatus);

function updateOnlineStatus() {
    onlineStatus = navigator.onLine;
    syncStatus.textContent = onlineStatus ? '🔄 Синхронизировано' : '⚠️ Офлайн-режим';
    syncStatus.className = onlineStatus ? 'sync-status online' : 'sync-status offline';
    
    if (onlineStatus) {
        syncPendingData(); // при появлении интернета синхронизируем
    }
}

// Загрузка данных при старте
async function initApp() {
    await loadClientsFromDB();
    setupEventListeners();
    
    if (onlineStatus) {
        await syncWithServer();
    }
}

// Загружаем клиентов из локальной базы
async function loadClientsFromDB() {
    const clients = await db.clients.toArray();
    displayClients(clients);
    populateClientSelect(clients);
}

// Отображаем клиентов
function displayClients(clients) {
    if (!clients.length) {
        clientsList.innerHTML = '<div class="empty-state">Нет клиентов. Добавьте первого!</div>';
        return;
    }
    
    clientsList.innerHTML = clients.map(client => `
        <div class="client-card" data-id="${client.id}">
            <h3>${client.name}</h3>
            <p>📞 ${client.phone}</p>
            <p>🚗 ${client.carNumber} ${client.carModel ? '('+client.carModel+')' : ''}</p>
            <p>📅 Посещений: ${client.visitCount || 0}</p>
            ${client.comment ? `<p class="comment">💬 ${client.comment}</p>` : ''}
            <button class="view-visits-btn" onclick="viewClientVisits(${client.id})">История</button>
        </div>
    `).join('');
}

// Поиск клиентов
clientSearch.addEventListener('input', async (e) => {
    const search = e.target.value.toLowerCase();
    const clients = await db.clients
        .filter(c => 
            c.name.toLowerCase().includes(search) ||
            c.phone.includes(search) ||
            c.carNumber.toLowerCase().includes(search)
        ).toArray();
    displayClients(clients);
});

// Добавление нового клиента
document.getElementById('add-client-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    
    const client = {
        name: document.getElementById('client-name').value,
        phone: document.getElementById('client-phone').value,
        carNumber: document.getElementById('client-car').value,
        carModel: document.getElementById('client-model').value,
        comment: document.getElementById('client-comment').value,
        visitCount: 0,
        timestamp: new Date().toISOString()
    };
    
    if (onlineStatus) {
        // Есть интернет - отправляем сразу
        try {
            const response = await fetch(API_URL, {
                method: 'POST',
                body: JSON.stringify({
                    action: 'addClient',
                    ...client
                })
            });
            const result = await response.json();
            if (result.success) {
                client.id = result.data.id;
                await db.clients.add(client);
                await loadClientsFromDB();
                e.target.reset();
            }
        } catch (error) {
            alert('Ошибка при сохранении. Попробуйте позже.');
        }
    } else {
        // Нет интернета - сохраняем локально и в очередь
        client.id = Date.now(); // временный ID
        client.pending = true;
        
        await db.clients.add(client);
        await db.pendingSync.add({
            type: 'addClient',
            data: client,
            timestamp: new Date().toISOString()
        });
        
        await loadClientsFromDB();
        e.target.reset();
        alert('Клиент сохранен локально. Будет отправлен при появлении интернета.');
    }
});

// Добавление посещения
document.getElementById('add-visit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    
    const visit = {
        clientId: parseInt(document.getElementById('visit-client').value),
        workDescription: document.getElementById('visit-work').value,
        cost: parseFloat(document.getElementById('visit-cost').value),
        paymentStatus: document.getElementById('visit-status').value,
        date: new Date().toISOString()
    };
    
    if (onlineStatus) {
        try {
            const response = await fetch(API_URL, {
                method: 'POST',
                body: JSON.stringify({
                    action: 'addVisit',
                    ...visit
                })
            });
            if (response.ok) {
                await db.visits.add(visit);
                // Обновляем счетчик посещений у клиента
                const client = await db.clients.get(visit.clientId);
                if (client) {
                    client.visitCount = (client.visitCount || 0) + 1;
                    await db.clients.put(client);
                }
                e.target.reset();
                alert('Посещение добавлено');
            }
        } catch (error) {
            alert('Ошибка');
        }
    } else {
        // Офлайн-режим
        await db.visits.add({...visit, pending: true});
        await db.pendingSync.add({
            type: 'addVisit',
            data: visit,
            timestamp: new Date().toISOString()
        });
        
        // Обновляем счетчик локально
        const client = await db.clients.get(visit.clientId);
        if (client) {
            client.visitCount = (client.visitCount || 0) + 1;
            await db.clients.put(client);
        }
        
        e.target.reset();
        alert('Посещение сохранено локально');
    }
});

// Синхронизация с сервером
async function syncWithServer() {
    if (!onlineStatus) return;
    
    syncStatus.textContent = '🔄 Синхронизация...';
    
    // Получаем данные с сервера
    try {
        const response = await fetch(API_URL + '?action=getClients');
        const result = await response.json();
        
        if (result.success) {
            // Очищаем локальную базу и сохраняем новые данные
            await db.clients.clear();
            await db.clients.bulkAdd(result.data);
        }
    } catch (error) {
        console.log('Ошибка синхронизации:', error);
    }
    
    // Отправляем накопленные офлайн-данные
    await syncPendingData();
    
    await loadClientsFromDB();
    syncStatus.textContent = '🔄 Синхронизировано';
}

// Отправка накопленных офлайн-данных
async function syncPendingData() {
    const pending = await db.pendingSync.toArray();
    
    for (let item of pending) {
        try {
            const response = await fetch(API_URL, {
                method: 'POST',
                body: JSON.stringify({
                    action: item.type,
                    ...item.data
                })
            });
            
            if (response.ok) {
                await db.pendingSync.delete(item.id);
            }
        } catch (error) {
            console.log('Не удалось отправить:', item);
        }
    }
}

// Заполнить select клиентами
async function populateClientSelect(clients) {
    const select = document.getElementById('visit-client');
    select.innerHTML = '<option value="">Выберите клиента</option>' + 
        clients.map(c => `<option value="${c.id}">${c.name} (${c.carNumber})</option>`).join('');
}

// Переключение вкладок
document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        
        document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
        document.getElementById(btn.dataset.tab + '-tab').classList.add('active');
        
        if (btn.dataset.tab === 'add') {
            populateClientSelectFromDB();
        }
    });
});

// Вспомогательная функция
async function populateClientSelectFromDB() {
    const clients = await db.clients.toArray();
    populateClientSelect(clients);
}

// Запуск приложения
initApp();
