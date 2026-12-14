-- Verify the locks the procedure retains until transaction commit, without leaving any demo data.
SET NOCOUNT ON;
SET XACT_ABORT ON;
DECLARE @id uniqueidentifier, @error nvarchar(160), @key uniqueidentifier=NEWID(), @owner varchar(200);
SELECT @owner=OwnerKey FROM dbo.Accounts WHERE Id='alice';
BEGIN TRANSACTION;
EXEC dbo.CreateBankTransfer @key, 100, 'normal', 100000000001, 200000000001,
 @owner, @transferId=@id OUTPUT, @transferError=@error OUTPUT, @returnRows=0;
IF @id IS NULL OR @error IS NOT NULL THROW 53000, 'Fixture transfer was not admitted.', 1;
IF APPLOCK_MODE('public','account:alice','Transaction') <> 'Exclusive'
 THROW 53001, 'Reservation must lock the source.', 1;
IF APPLOCK_MODE('public','account:bob','Transaction') <> 'NoLock'
 THROW 53002, 'Reservation must not lock the recipient.', 1;
ROLLBACK TRANSACTION;
PRINT 'PASS: transfer admission locks only the source and rolls back cleanly.';
